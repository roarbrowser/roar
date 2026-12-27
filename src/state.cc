#include "state.h"
#include "model_chat.h"

#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <sys/stat.h>
#ifdef _WIN32
#include <direct.h>
#include <io.h>
#define mkdir(path, mode) _mkdir(path)
#define chmod _chmod
#else
#include <pwd.h>
#include <unistd.h>
#endif
#include <vector>

#include "atomic_write.h"
#include "github_query.h"
#include "notify_prefs.h"
#include "include/cef_parser.h"

namespace roar {

namespace {

constexpr size_t kMaxArchive = 300;
constexpr size_t kMaxHistory = 5000;
constexpr size_t kMaxPages = 800;
constexpr size_t kMaxPageChars = 16000;

int CountPinned(CefRefPtr<CefDictionaryValue> d) {
  auto list = d ? d->GetList("tabs") : nullptr;
  int n = 0;
  for (size_t i = 0; list && i < list->GetSize(); ++i)
    if (auto t = list->GetDictionary(i); t && t->GetBool("pinned")) ++n;
  return n;
}

void WriteJson(const std::string& dir, const std::string& name, CefRefPtr<CefDictionaryValue> d) {
  auto root = CefValue::Create();
  root->SetDictionary(d);
  mkdir(dir.c_str(), 0700);
  WriteIfChanged(dir + "/" + name, CefWriteJSON(root, JSON_WRITER_DEFAULT).ToString());
}

// The main instance's data dir: ~/Library/Application Support/Roar on macOS, %APPDATA%/Roar on
// Windows, $XDG_DATA_HOME/Roar (or ~/.local/share/Roar) on Linux.
std::string MainDir() {
#ifdef _WIN32
  const char* a = std::getenv("APPDATA");
  return std::string(a ? a : "") + "/Roar";
#elif defined(__APPLE__)
  return Home() + "/Library/Application Support/Roar";
#else
  const char* xdg = std::getenv("XDG_DATA_HOME");
  return std::string(xdg && *xdg ? xdg : Home() + "/.local/share") + "/Roar";
#endif
}

// Drops the oldest ~10% once a map passes `cap`, so trimming is not a full scan per insert.
template <typename Map, typename Time>
void TrimOldest(Map& m, size_t cap, Time time) {
  if (m.size() <= cap) return;
  std::vector<typename Map::iterator> its;
  for (auto it = m.begin(); it != m.end(); ++it) its.push_back(it);
  size_t drop = std::min(its.size(), m.size() - cap + cap / 10);
  std::nth_element(its.begin(), its.begin() + (drop - 1), its.end(),
                   [&](auto a, auto b) { return time(a->second) < time(b->second); });
  for (size_t i = 0; i < drop; ++i) m.erase(its[i]);
}

std::string Str(CefRefPtr<CefDictionaryValue> d, const char* key, const std::string& def = "") {
  return d && d->GetType(key) == VTYPE_STRING ? d->GetString(key).ToString() : def;
}
double Num(CefRefPtr<CefDictionaryValue> d, const char* key, double def = 0) {
  if (!d) return def;
  if (d->GetType(key) == VTYPE_DOUBLE) return d->GetDouble(key);
  if (d->GetType(key) == VTYPE_INT) return d->GetInt(key);
  return def;
}
bool Bool(CefRefPtr<CefDictionaryValue> d, const char* key, bool def = false) {
  return d && d->GetType(key) == VTYPE_BOOL ? d->GetBool(key) : def;
}

}  // namespace

std::string ReadFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return "";
  std::stringstream buf;
  buf << in.rdbuf();
  return buf.str();
}

std::string Home() {
#ifdef _WIN32
  const char* h = std::getenv("USERPROFILE");
  return h ? h : "";
#else
  const char* h = std::getenv("HOME");
  if (h && *h) return h;
  const passwd* pw = getpwuid(getuid());
  return pw && pw->pw_dir ? pw->pw_dir : "";
#endif
}

double NowSeconds() {
  using namespace std::chrono;
  return duration_cast<duration<double>>(system_clock::now().time_since_epoch()).count();
}

State& State::Get() {
  static State* state = new State();
  return *state;
}

std::string State::Dir() const {
  const char* override_dir = std::getenv("ROAR_DATA_DIR");
  if (override_dir && *override_dir) return override_dir;
  std::string dir = MainDir();
  // Extra instances (platform::InstanceName) sit beside the main data dir.
  const char* instance = std::getenv("ROAR_INSTANCE");
  return instance && *instance ? dir + "-" + instance : dir;
}

int State::NewSpaceId() {
  int id = next_space_id++;
  std::error_code ec;
  while (std::filesystem::exists(ProfileDir(id), ec)) id = next_space_id++;
  return id;
}

std::string State::ProfileDir(int space) const {
  return Dir() + (space == 0 ? "/Default" : "/Space-" + std::to_string(space));
}

std::string SpaceKey(int space, const std::string& url) {
  return space == 0 ? url : std::to_string(space) + "\t" + url;
}

namespace {
// Splits a SpaceKey back into its space and URL.
std::pair<int, std::string> SplitKey(const std::string& key) {
  size_t tab = key.find('\t');
  // Only "<digits>\t<url>" is a space key; anything else is a space-0 URL that holds a tab.
  if (tab == std::string::npos || tab == 0 || key.find_first_not_of("0123456789") != tab) return {0, key};
  return {std::atoi(key.c_str()), key.substr(tab + 1)};
}
}  // namespace

void State::Load() {
  spaces = {{0, "Personal"}};
  if (auto root = CefParseJSON(ReadFile(Dir() + "/pages.json"), JSON_PARSER_RFC);
      root && root->GetType() == VTYPE_DICTIONARY) {
    auto p = root->GetDictionary();
    CefDictionaryValue::KeyList keys;
    p->GetKeys(keys);
    for (const auto& k : keys) {
      auto e = p->GetDictionary(k);
      auto [space, url] = SplitKey(k.ToString());
      pages[k.ToString()] = {Str(e, "title"), Str(e, "text"), Num(e, "indexedAt"), space, url};
    }
  }
  // History is megabytes, so it lives in history.json and is written rarely (Controller::SaveSlowSoon).
  auto load_history = [this](CefRefPtr<CefDictionaryValue> h) {
    CefDictionaryValue::KeyList keys;
    h->GetKeys(keys);
    for (const auto& k : keys) {
      auto e = h->GetDictionary(k);
      history[k.ToString()] = {Str(e, "title"), static_cast<int>(Num(e, "visits")),
                               Num(e, "lastVisit"), SplitKey(k.ToString()).first};
    }
  };
  if (auto root = CefParseJSON(ReadFile(Dir() + "/history.json"), JSON_PARSER_RFC);
      root && root->GetType() == VTYPE_DICTIONARY)
    load_history(root->GetDictionary());
  std::string text = ReadFile(Dir() + "/state.json");
  // A new window (an extra instance) starts with the main window's spaces and pins.
  const char* instance = std::getenv("ROAR_INSTANCE");
  const char* data_dir = std::getenv("ROAR_DATA_DIR");
  bool seed = instance && *instance && !(data_dir && *data_dir);
  if (seed && !text.empty()) {  // Its own state counts once it has a second space or a pin.
    auto own = CefParseJSON(text, JSON_PARSER_RFC);
    auto od = own && own->GetType() == VTYPE_DICTIONARY ? own->GetDictionary() : nullptr;
    auto sp = od ? od->GetList("spaces") : nullptr;
    bool pinned = false;
    if (auto tl = od ? od->GetList("tabs") : nullptr)
      for (size_t i = 0; i < tl->GetSize(); ++i) pinned |= Bool(tl->GetDictionary(i), "pinned");
    seed = !pinned && (!sp || sp->GetSize() <= 1);
  }
  if (seed) {
    std::string main = ReadFile(MainDir() + "/state.json");
    if (!main.empty()) text = main;
    else seed = false;
  }
  // Keeps the state of the last three launches: state.json.launch-1 is the newest.
  if (!text.empty()) {
    const std::string base = Dir() + "/state.json.launch-";
    // Rotate only once the new copy is safely on disk.
    if (AtomicWrite(base + "0", text)) {
      std::rename((base + "2").c_str(), (base + "3").c_str());
      std::rename((base + "1").c_str(), (base + "2").c_str());
      std::rename((base + "0").c_str(), (base + "1").c_str());
    }
  }
  CefRefPtr<CefValue> root = CefParseJSON(text, JSON_PARSER_RFC);
  // A first launch saves the per-type notification defaults too, so a restored backup matches.
  if (!root || root->GetType() != VTYPE_DICTIONARY) return void(settings.notifications = NotifyMigrate(settings));
  CefRefPtr<CefDictionaryValue> d = root->GetDictionary();

  if (auto list = d->GetList("tabs")) {
    for (size_t i = 0; i < list->GetSize(); ++i) {
      auto t = list->GetDictionary(i);
      tabs.push_back({Str(t, "url"), Str(t, "title"), Bool(t, "pinned"), Num(t, "lastActive"),
                      static_cast<int>(Num(t, "space")), static_cast<int>(Num(t, "group")), Str(t, "icon"), Str(t, "favicon"), Bool(t, "agent"), Num(t, "agentLast"), Str(t, "name"), Str(t, "askLlm"),
                      static_cast<int>(Num(t, "window"))});
    }
  }
  active_index = static_cast<int>(Num(d, "activeIndex"));
  if (auto list = d->GetList("archive")) {
    for (size_t i = 0; i < list->GetSize(); ++i) {
      auto t = list->GetDictionary(i);
      ArchivedTab a{Str(t, "url"), Str(t, "title"), Num(t, "archivedAt"), static_cast<int>(Num(t, "space"))};
      // A group or space: its tabs, groups and the space itself. Older files hold tabs only.
      a.kind = Str(t, "kind");
      if (a.kind != "group" && a.kind != "space") a.kind.clear();
      if (auto tl = t->GetList("tabs"))
        for (size_t j = 0; j < tl->GetSize(); ++j)
          if (auto x = tl->GetDictionary(j)) {
            SavedTab st;
            st.url = Str(x, "url"), st.title = Str(x, "title"), st.pinned = Bool(x, "pinned");
            st.last_active = Num(x, "lastActive"), st.group = static_cast<int>(Num(x, "group"));
            st.icon = Str(x, "icon"), st.favicon = Str(x, "favicon"), st.name = Str(x, "name");
            st.space = a.space;
            if (!st.url.empty()) a.tabs.push_back(st);
          }
      if (auto gl = t->GetList("groups"))
        for (size_t j = 0; j < gl->GetSize(); ++j)
          if (auto g = gl->GetDictionary(j))
            a.groups.push_back({static_cast<int>(Num(g, "id")), Str(g, "name", "Group"), Str(g, "color"), a.space,
                                Bool(g, "pinned"), Bool(g, "collapsed"), static_cast<int>(Num(g, "parent"))});
      if (auto sp = t->GetDictionary("spaceInfo")) {
        a.space_info = {a.space, Str(sp, "name", "Space"), Str(sp, "color"), {}};
        if (auto pins = sp->GetList("pinnedExtensions"))
          for (size_t j = 0; j < pins->GetSize(); ++j) a.space_info.pinned_extensions.push_back(pins->GetString(j));
        a.space_info.agents = Bool(sp, "agents", true);
        a.space_info.icon = Str(sp, "icon");
      }
      a.removed = a.kind == "space" && Bool(t, "removed");
      // A group with no tabs left to bring back is nothing to restore; a removed space still is.
      if (a.tabs.empty() && (a.kind == "group" || (a.kind == "space" && !a.removed))) continue;
      if (a.kind.empty() && a.url.empty()) continue;
      archive.push_back(std::move(a));
    }
  }
  // A state.json that still holds history (before 1.7.4, or a restored backup) wins and moves it to history.json.
  if (auto h = d->GetDictionary("history")) {
    history.clear();
    load_history(h);
    SaveHistory();
  }
  if (auto s = d->GetDictionary("settings")) {
    settings.search_migrated = false;  // A file without the key predates the picker.
    settings.agent_page_15 = false;  // A file without it predates the 15 s agent page card.
    settings.agent_needs_45 = false;  // A file without it predates the 45 s agent needs-you card.
    settings.github_recent = false;  // A file without it predates the 60-day pull request default.
    settings.chat_defaults_seen = "openai,anthropic";  // A file without it predates Perplexity.
    settings.ping_version.clear();  // A file without it predates install counting: its next report is an update.
    for (const auto& f : SettingFields())
      std::visit([&](auto m) {
        auto& v = settings.*m;
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, bool>) v = Bool(s, f.key, v);
        else if constexpr (std::is_same_v<T, std::string>) v = Str(s, f.key, v);
        else v = static_cast<T>(Num(s, f.key, v));
      }, f.member);
    // Google was the old default, saved though nothing let anyone pick it. Move it once; after
    // that Settings offers Google, so a saved Google is a choice.
    if (!settings.search_migrated && settings.search_url == "https://www.google.com/search?q=")
      settings.search_url = "https://duckduckgo.com/?q=";
    settings.search_migrated = true;
    // The old global "no counts" becomes each footer button's own setting.
    if (!settings.sidebar_counts && settings.hidden_counts.empty()) settings.hidden_counts = R"({"cl-btn":1,"gh-btn":1,"gm-btn":1})";
    settings.sidebar_counts = true;
    if (settings.notifications.empty()) settings.notifications = NotifyMigrate(settings);
    if (!settings.agent_page_15) settings.notifications = NotifyMoveDefault(settings.notifications, "agentPage", 45, 15);
    if (!settings.agent_needs_45) settings.notifications = NotifyMoveDefault(settings.notifications, "agentNeeds", 120, 45);
    settings.agent_page_15 = settings.agent_needs_45 = true;
    // Key providers added to the defaults later (Perplexity) join a saved list once (ChatDefaultsToAdd).
    if (auto saved = CefParseJSON(settings.chat_providers, JSON_PARSER_RFC); saved && saved->GetType() == VTYPE_LIST) {
      auto have = saved->GetList();
      auto defs = CefParseJSON(Settings{}.chat_providers, JSON_PARSER_RFC)->GetList();
      std::vector<std::pair<std::string, std::string>> h, dk;
      for (size_t j = 0; j < have->GetSize(); ++j)
        if (auto p = have->GetDictionary(j)) h.push_back({p->GetString("id"), p->GetString("url")});
      std::vector<size_t> keyed;
      for (size_t i = 0; i < defs->GetSize(); ++i)
        if (auto p = defs->GetDictionary(i); p->GetBool("key")) keyed.push_back(i), dk.push_back({p->GetString("id"), p->GetString("url")});
      std::vector<std::string> seen;
      for (size_t a = 0, b; a <= settings.chat_defaults_seen.size(); a = b + 1)
        b = std::min(settings.chat_defaults_seen.find(',', a), settings.chat_defaults_seen.size()), seen.push_back(settings.chat_defaults_seen.substr(a, b - a));
      auto add = ChatDefaultsToAdd(h, dk, seen);
      for (size_t i : add) have->SetDictionary(have->GetSize(), defs->GetDictionary(keyed[i])->Copy(false));
      if (!add.empty()) settings.chat_providers = CefWriteJSON(saved, JSON_WRITER_DEFAULT).ToString();
    }
    settings.chat_defaults_seen = Settings{}.chat_defaults_seen;
    // The old defaults listed pull requests without recent activity too.
    if (!settings.github_recent) settings.github_query = MoveGitHubDefault(settings.github_query, Settings{}.github_query);
    settings.github_recent = true;
  }
  if (auto z = d->GetDictionary("zoom")) {
    CefDictionaryValue::KeyList keys;
    z->GetKeys(keys);
    for (const auto& k : keys) zoom[k.ToString()] = Num(z, k.ToString().c_str());
  }
  if (auto list = d->GetList("spaces"); list && list->GetSize() > 0) {
    spaces.clear();
    for (size_t i = 0; i < list->GetSize(); ++i) {
      auto sp = list->GetDictionary(i);
      // A missing or repeated id would become a second space 0 (or alias another space): skip it.
      if (!sp || (sp->GetType("id") != VTYPE_INT && sp->GetType("id") != VTYPE_DOUBLE) ||
          FindSpace(static_cast<int>(Num(sp, "id"))))
        continue;
      spaces.push_back({static_cast<int>(Num(sp, "id")), Str(sp, "name", "Space"), Str(sp, "color", ""), {}});
      if (auto pins = sp->GetList("pinnedExtensions"))
        for (size_t j = 0; j < pins->GetSize(); ++j) spaces.back().pinned_extensions.push_back(pins->GetString(j));
      spaces.back().agents = Bool(sp, "agents", true);
      spaces.back().icon = Str(sp, "icon", "");
      if (!seed && !recheck_fill) {  // They are about this folder's own profiles as they were.
        spaces.back().fill_gone = Bool(sp, "fillGone", false);
        spaces.back().fill_none = Bool(sp, "fillNone", false);
        spaces.back().fill_told = Bool(sp, "fillTold", false);
      }
    }
    // Space 0 (the global profile) must always exist.
    if (!FindSpace(0)) spaces.insert(spaces.begin(), {0, "Personal"});
  }
  active_space = static_cast<int>(Num(d, "activeSpace"));
  github_space = static_cast<int>(Num(d, "githubSpace", -1));
  if (!FindSpace(github_space)) github_space = -1;
  next_space_id = static_cast<int>(Num(d, "nextSpaceId", 1));
  if (auto list = d->GetList("groups")) {
    for (size_t i = 0; i < list->GetSize(); ++i) {
      auto g = list->GetDictionary(i);
      groups.push_back({static_cast<int>(Num(g, "id")), Str(g, "name", "Group"), Str(g, "color"),
                        static_cast<int>(Num(g, "space")), Bool(g, "pinned"), Bool(g, "collapsed"),
                        static_cast<int>(Num(g, "parent"))});
    }
  }
  next_group_id = static_cast<int>(Num(d, "nextGroupId", 1));
  // A parent that is gone, in another space, or a loop puts the group back at the top level.
  for (auto& g : groups) {
    TabGroup* p = FindGroup(g.parent);
    if (!p || p->space != g.space) g.parent = 0;
  }
  for (auto& g : groups) {
    int at = g.parent;
    for (size_t n = 0; at && n <= groups.size(); ++n) at = FindGroup(at)->parent;
    if (at) g.parent = 0;
  }
  if (seed) {  // Keep only spaces, pinned tabs and their groups.
    std::vector<int> drop;
    for (const auto& g : groups)
      if (!GroupPinned(g.id)) drop.push_back(g.id);
    std::erase_if(groups, [&](const TabGroup& g) { return std::count(drop.begin(), drop.end(), g.id); });
    std::erase_if(tabs, [&](const SavedTab& t) { return !t.pinned && !FindGroup(t.group); });
    archive.clear();
    history.clear();
    pages.clear();
    active_index = 0;
  }
  for (const auto& g : groups) next_group_id = std::max(next_group_id, g.id + 1);
  for (const auto& sp : spaces) next_space_id = std::max(next_space_id, sp.id + 1);
  // Ids held in Recently Closed stay taken: restoring a group or a removed space finds itself by id.
  for (const auto& a : archive) {
    for (const auto& g : a.groups) next_group_id = std::max(next_group_id, g.id + 1);
    if (a.kind == "space") next_space_id = std::max(next_space_id, a.space + 1);
  }
  if (!FindSpace(active_space)) active_space = spaces.front().id;
  // Tabs from a space that no longer exists fall back to the first space.
  for (auto& t : tabs)
    if (!FindSpace(t.space)) t.space = spaces.front().id;
  groups.erase(std::remove_if(groups.begin(), groups.end(),
                              [&](const TabGroup& g) { return !FindSpace(g.space); }),
               groups.end());
  for (auto& t : tabs)
    if (!FindGroup(t.group)) t.group = 0;
  filled_pinned_groups_ = FilledPinnedGroups();
#ifdef _WIN32
  // Stock CEF has no CDP token or space filter: agents stay off until Settings turns them on, new installs and old alike.
  if (!settings.cdp_win_off) settings.cdp_win_off = true, settings.cdp_enabled = false;
#endif
}

bool State::GroupPinned(int id) {
  // Bounded: a loop (never saved, see Load) cannot hang.
  for (size_t n = 0; n <= groups.size(); ++n) {
    TabGroup* g = FindGroup(id);
    if (!g) return false;
    if (g->pinned) return true;
    id = g->parent;
  }
  return false;
}

std::set<int> State::FilledPinnedGroups() {
  std::set<int> ids;
  for (const auto& t : tabs)
    if (t.group && GroupPinned(t.group)) ids.insert(t.group);
  return ids;
}

TabGroup* State::FindGroup(int id) {
  for (auto& g : groups)
    if (g.id == id) return &g;
  return nullptr;
}

Space* State::FindSpace(int id) {
  for (auto& s : spaces)
    if (s.id == id) return &s;
  return nullptr;
}

void State::Save() {
  auto d = CefDictionaryValue::Create();
  auto tl = CefListValue::Create();
  for (size_t i = 0; i < tabs.size(); ++i) {
    auto t = CefDictionaryValue::Create();
    t->SetString("url", tabs[i].url);
    t->SetString("title", tabs[i].title);
    t->SetBool("pinned", tabs[i].pinned);
    t->SetDouble("lastActive", tabs[i].last_active);
    t->SetInt("space", tabs[i].space);
    t->SetInt("group", tabs[i].group);
    if (!tabs[i].icon.empty()) t->SetString("icon", tabs[i].icon);
    if (!tabs[i].favicon.empty()) t->SetString("favicon", tabs[i].favicon);
    if (!tabs[i].name.empty()) t->SetString("name", tabs[i].name);
    if (!tabs[i].ask_llm.empty()) t->SetString("askLlm", tabs[i].ask_llm);
    if (tabs[i].win) t->SetInt("window", tabs[i].win);
    if (tabs[i].agent) t->SetBool("agent", true), t->SetDouble("agentLast", tabs[i].agent_last);
    tl->SetDictionary(i, t);
  }
  d->SetList("tabs", tl);
  d->SetInt("activeIndex", active_index);
  auto al = CefListValue::Create();
  for (size_t i = 0; i < archive.size(); ++i) {
    auto t = CefDictionaryValue::Create();
    t->SetString("url", archive[i].url);
    t->SetString("title", archive[i].title);
    t->SetDouble("archivedAt", archive[i].archived_at);
    t->SetInt("space", archive[i].space);
    const ArchivedTab& a = archive[i];
    if (!a.kind.empty()) {
      t->SetString("kind", a.kind);
      auto unit_tabs = CefListValue::Create();
      for (const auto& x : a.tabs) {
        auto st = CefDictionaryValue::Create();
        st->SetString("url", x.url);
        st->SetString("title", x.title);
        if (x.pinned) st->SetBool("pinned", true);
        if (x.group) st->SetInt("group", x.group);
        st->SetDouble("lastActive", x.last_active);
        if (!x.icon.empty()) st->SetString("icon", x.icon);
        if (!x.favicon.empty()) st->SetString("favicon", x.favicon);
        if (!x.name.empty()) st->SetString("name", x.name);
        unit_tabs->SetDictionary(unit_tabs->GetSize(), st);
      }
      t->SetList("tabs", unit_tabs);
      auto gl = CefListValue::Create();
      for (const auto& x : a.groups) {
        auto g = CefDictionaryValue::Create();
        g->SetInt("id", x.id);
        g->SetString("name", x.name);
        g->SetString("color", x.color);
        g->SetBool("pinned", x.pinned);
        g->SetBool("collapsed", x.collapsed);
        g->SetInt("parent", x.parent);
        gl->SetDictionary(gl->GetSize(), g);
      }
      t->SetList("groups", gl);
    }
    if (a.kind == "space") {
      auto sp = CefDictionaryValue::Create();
      sp->SetString("name", a.space_info.name);
      sp->SetString("color", a.space_info.color);
      sp->SetBool("agents", a.space_info.agents);
      sp->SetString("icon", a.space_info.icon);
      auto pins = CefListValue::Create();
      for (size_t j = 0; j < a.space_info.pinned_extensions.size(); ++j) pins->SetString(j, a.space_info.pinned_extensions[j]);
      sp->SetList("pinnedExtensions", pins);
      t->SetDictionary("spaceInfo", sp);
      if (a.removed) t->SetBool("removed", true);
    }
    al->SetDictionary(i, t);
  }
  d->SetList("archive", al);
  auto s = CefDictionaryValue::Create();
  for (const auto& f : SettingFields())
    std::visit([&](auto m) {
      const auto& v = settings.*m;
      using T = std::decay_t<decltype(v)>;
      if constexpr (std::is_same_v<T, bool>) s->SetBool(f.key, v);
      else if constexpr (std::is_same_v<T, int>) s->SetInt(f.key, v);
      else if constexpr (std::is_same_v<T, double>) s->SetDouble(f.key, v);
      else s->SetString(f.key, v);
    }, f.member);
  d->SetDictionary("settings", s);
  auto zl = CefDictionaryValue::Create();
  for (const auto& [host, level] : zoom) zl->SetDouble(host, level);
  d->SetDictionary("zoom", zl);
  auto sl = CefListValue::Create();
  for (size_t i = 0; i < spaces.size(); ++i) {
    auto sp = CefDictionaryValue::Create();
    sp->SetInt("id", spaces[i].id);
    sp->SetString("name", spaces[i].name);
    sp->SetString("color", spaces[i].color);
    sp->SetBool("agents", spaces[i].agents);
    sp->SetString("icon", spaces[i].icon);
    if (spaces[i].fill_gone) sp->SetBool("fillGone", true);
    if (spaces[i].fill_none) sp->SetBool("fillNone", true);
    if (spaces[i].fill_told) sp->SetBool("fillTold", true);
    auto pins = CefListValue::Create();
    for (size_t j = 0; j < spaces[i].pinned_extensions.size(); ++j) pins->SetString(j, spaces[i].pinned_extensions[j]);
    sp->SetList("pinnedExtensions", pins);
    sl->SetDictionary(i, sp);
  }
  d->SetList("spaces", sl);
  d->SetInt("activeSpace", active_space);
  d->SetInt("githubSpace", github_space);
  d->SetInt("nextSpaceId", next_space_id);
  auto gl = CefListValue::Create();
  for (size_t i = 0; i < groups.size(); ++i) {
    auto g = CefDictionaryValue::Create();
    g->SetInt("id", groups[i].id);
    g->SetString("name", groups[i].name);
    g->SetString("color", groups[i].color);
    g->SetInt("space", groups[i].space);
    g->SetBool("pinned", groups[i].pinned);
    g->SetBool("collapsed", groups[i].collapsed);
    g->SetInt("parent", groups[i].parent);
    gl->SetDictionary(i, g);
  }
  d->SetList("groups", gl);
  d->SetInt("nextGroupId", next_group_id);
  // A save that drops every pinned tab, or every tab of a pinned group that still
  // stands, first sets the old file aside as state.json.lost-pins, so a bad quit
  // cannot silently wipe them.
  std::set<int> filled = FilledPinnedGroups();
  bool emptied = std::any_of(filled_pinned_groups_.begin(), filled_pinned_groups_.end(),
                             [&](int id) { return GroupPinned(id) && !filled.count(id); });
  if (emptied || CountPinned(d) == 0) {
    const std::string path = Dir() + "/state.json";
    const std::string old = ReadFile(path);
    auto prev = CefParseJSON(old, JSON_PARSER_RFC);
    if (prev && prev->GetType() == VTYPE_DICTIONARY && (emptied || CountPinned(prev->GetDictionary()) > 0)) {
      std::ofstream(path + ".lost-pins", std::ios::trunc) << old;
      chmod((path + ".lost-pins").c_str(), 0600);
    }
  }
  filled_pinned_groups_ = std::move(filled);
  WriteJson(Dir(), "state.json", d);
}

void State::SaveHistory() {
  auto h = CefDictionaryValue::Create();
  for (const auto& [key, e] : history) {
    auto v = CefDictionaryValue::Create();
    v->SetString("title", e.title);
    v->SetInt("visits", e.visits);
    v->SetDouble("lastVisit", e.last_visit);
    h->SetDictionary(key, v);
  }
  WriteJson(Dir(), "history.json", h);
}

void State::SavePages() {
  pages_dirty = false;
  auto d = CefDictionaryValue::Create();
  for (const auto& [key, p] : pages) {
    auto v = CefDictionaryValue::Create();
    v->SetString("title", p.title);
    v->SetString("text", p.text);
    v->SetDouble("indexedAt", p.indexed_at);
    d->SetDictionary(key, v);
  }
  WriteJson(Dir(), "pages.json", d);
}

void State::SetPageText(int space, const std::string& url, const std::string& title,
                        const std::string& text) {
  if (url.rfind("http", 0) != 0 || text.empty()) return;
  std::string clipped = text.substr(0, kMaxPageChars);
  // Don't cut a UTF-8 sequence in half (only when clipped: an intact last character stays).
  if (clipped.size() < text.size())
    while (!clipped.empty() && (static_cast<unsigned char>(clipped.back()) & 0xC0) == 0x80)
      clipped.pop_back();
  if (clipped.size() < text.size() && !clipped.empty() && (static_cast<unsigned char>(clipped.back()) & 0x80))
    clipped.pop_back();
  PageText& page = pages[SpaceKey(space, url)];
  // The same text again only moves indexed_at, which waits for the next real change or quit.
  if (page.title != title || page.text != clipped) pages_dirty = true;
  page = {title, clipped, NowSeconds(), space, url};
  TrimOldest(pages, kMaxPages, [](const auto& p) { return p.indexed_at; });
}

void State::RecordVisit(int space, const std::string& url, const std::string& title) {
  if (url.rfind("http", 0) != 0) return;
  auto& e = history[SpaceKey(space, url)];
  e.space = space;
  e.visits += 1;
  e.last_visit = NowSeconds();
  if (!title.empty()) e.title = title;
  TrimOldest(history, kMaxHistory, [](const auto& e) { return e.last_visit; });
}

void State::AddArchived(int space, const std::string& url, const std::string& title) {
  if (url.empty() || url.rfind("roar:", 0) == 0) return;
  // The same page closed again moves up; a group or space holding it keeps its copy.
  archive.erase(std::remove_if(archive.begin(), archive.end(),
                               [&](const ArchivedTab& a) { return a.kind.empty() && a.url == url && a.space == space; }),
                archive.end());
  archive.insert(archive.begin(), {url, title, NowSeconds(), space});
  if (archive.size() > kMaxArchive) archive.resize(kMaxArchive);
}

void State::AddArchived(ArchivedTab unit) {
  unit.archived_at = NowSeconds();
  unit.url.clear();
  archive.insert(archive.begin(), std::move(unit));
  if (archive.size() > kMaxArchive) archive.resize(kMaxArchive);
}

bool State::ArchiveShown(const ArchivedTab& a, int space) {
  return a.space == space || (a.kind == "space" && !FindSpace(a.space));
}

std::string ArchiveLabel(const ArchivedTab& a) {
  if (a.kind.empty()) return a.title.empty() ? a.url : a.title;
  std::string n = std::to_string(a.tabs.size()) + (a.tabs.size() == 1 ? " tab" : " tabs");
  if (a.kind == "group") return a.title + " (" + n + ")";
  if (a.removed) return "Space “" + a.title + "” (" + n + ")";
  return "All tabs in " + a.title + " (" + n + ")";
}

}  // namespace roar
