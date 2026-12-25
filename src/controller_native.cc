// Desktop apps that registered with Chrome only (Mac): copies of their native messaging manifests in Roar's own folder
// (native_hosts.h). An extension connects through a copy when it is installed and either no space open to agents has it,
// or the person allowed it in Settings > Extensions. Windows' engine reads Chrome's registry keys itself.
#include "controller.h"
#include "include/base/cef_callback.h"
#include "include/base/cef_logging.h"
#include "include/cef_parser.h"
#include "include/cef_preference.h"
#include "include/wrapper/cef_closure_task.h"
#include "platform.h"
#include "state.h"
#ifdef __APPLE__
#include <libproc.h>
#include <signal.h>
#include <sys/sysctl.h>

#include "native_hosts.h"
#endif

namespace roar {

#ifdef __APPLE__
namespace {

constexpr char kExt[] = "chrome-extension://";
constexpr char kEngineHosts[] = "/Library/Application Support/Chromium/NativeMessagingHosts";

bool Has(const std::string& s, const char* prefix) { return s.rfind(prefix, 0) == 0; }

CefRefPtr<CefDictionaryValue> ParseDict(const std::string& text) {
  auto v = CefParseJSON(text, JSON_PARSER_RFC);
  return v && v->GetType() == VTYPE_DICTIONARY ? v->GetDictionary() : nullptr;
}

std::optional<native_hosts::Manifest> ParseManifest(const std::string& text) {
  auto d = ParseDict(text);
  if (!d) return std::nullopt;
  native_hosts::Manifest m{d->GetString("name"), d->GetString("description"), d->GetString("type"), d->GetString("path"), {}};
  auto list = d->GetList("allowed_origins");
  for (size_t i = 0; list && i < list->GetSize(); ++i) m.origins.push_back(list->GetString(i));
  return m;
}

std::set<std::string> Ids(const std::string& csv) {
  std::set<std::string> out;
  std::stringstream ss(csv);
  for (std::string id; std::getline(ss, id, ',');)
    if (!id.empty()) out.insert(id);
  return out;
}

std::string Join(const std::set<std::string>& ids) {
  std::string out;
  for (const auto& id : ids) out += (out.empty() ? "" : ",") + id;
  return out;
}

// Ends the desktop app programs the engine started for these extensions, which closes their connections. The engine
// starts each as its own child and gives it the extension's address as an argument.
void StopHosts(const std::set<std::string>& ids) {
  if (ids.empty()) return;
  std::vector<pid_t> kids(4096);
  int n = proc_listchildpids(getpid(), kids.data(), static_cast<int>(kids.size() * sizeof(pid_t)));
  for (int i = 0; i < n && i < static_cast<int>(kids.size()); ++i) {
    int mib[] = {CTL_KERN, KERN_PROCARGS2, kids[i]};
    size_t size = 0;
    if (kids[i] <= 0 || sysctl(mib, 3, nullptr, &size, nullptr, 0) != 0) continue;
    std::string args(size, '\0');
    if (sysctl(mib, 3, args.data(), &size, nullptr, 0) != 0) continue;
    args.resize(size);
    for (const auto& id : ids)
      if (args.find(std::string(1, '\0') + kExt + id + "/" + '\0') != std::string::npos) {
        kill(kids[i], SIGTERM);
        break;
      }
  }
}

class ExtensionsObserver : public CefPreferenceObserver {
 public:
  void OnPreferenceChanged(const CefString&) override { Controller::Get()->NativeHostsSoon(); }

 private:
  IMPLEMENT_REFCOUNTING(ExtensionsObserver);
};

}  // namespace

// Id -> folder of every extension in a space, turned off or not.
std::map<std::string, std::string> Controller::SpaceExtensions(int space) {
  std::map<std::string, std::string> out;
  std::string profile = State::Get().ProfileDir(space);
  auto add = [&](CefRefPtr<CefDictionaryValue> settings) {
    CefDictionaryValue::KeyList ids;
    if (!settings || !settings->GetKeys(ids)) return;
    for (const auto& key : ids) {
      auto e = settings->GetDictionary(key);
      std::string path = e ? e->GetString("path").ToString() : "";
      if (!path.empty()) out[key.ToString()] = path[0] == '/' ? path : profile + "/Extensions/" + path;
    }
  };
  if (space == 0 || ready_spaces_.count(space)) {
    auto ctx = SpaceContext(space);
    auto all = ctx ? ctx->GetPreference("extensions.settings") : nullptr;
    add(all && all->GetType() == VTYPE_DICTIONARY ? all->GetDictionary() : nullptr);
  } else {  // Its profile isn't open yet: what it saved last.
    const std::string files[] = {profile + "/Preferences", profile + "/Secure Preferences"};
    std::string stamp;
    for (const auto& file : files) {
      struct stat st;
      stamp += stat(file.c_str(), &st) != 0 ? "-|"
          : std::to_string(st.st_ino) + "," + std::to_string(st.st_size) + "," + std::to_string(st.st_mtimespec.tv_sec) + "." +
                std::to_string(st.st_mtimespec.tv_nsec) + "|";
    }
    auto& saved = native_saved_[space];
    if (saved.first == stamp) return saved.second;
    for (const auto& file : files) {
      auto d = ParseDict(native_hosts::ReadAll(file));
      auto ext = d ? d->GetDictionary("extensions") : nullptr;
      add(ext ? ext->GetDictionary("settings") : nullptr);
    }
    saved = {stamp, out};
  }
  return out;
}

void Controller::WatchExtensions(int space) {
  auto ctx = SpaceContext(space);
  if (ctx) ext_watch_[space] = ctx->AddPreferenceObserver("extensions.settings", new ExtensionsObserver());
  NativeHostsSoon();
}

void Controller::NativeHostsSoon() {
  if (native_soon_) return;
  native_soon_ = true;
  CefPostTask(TID_UI, base::BindOnce([] {
    Controller::Get()->native_soon_ = false;
    if (!Controller::Get()->closing_) Controller::Get()->SyncNativeHosts();
  }));
}

// Settings, spaces or their agent access changed: only then is there anything to do.
void Controller::NativeHostsIfChanged() {
  const Settings& s = State::Get().settings;
  std::string now = std::string(s.chrome_native_hosts ? "1" : "0") + (cdp_on_ ? "1" : "0") + AgentScreenMode() + "|" + s.native_allowed;
  for (const auto& sp : State::Get().spaces) now += "|" + std::to_string(sp.id) + (sp.agents ? "a" : "");
  if (now == native_state_) return;
  native_state_ = now;
  SyncNativeHosts();
}

void Controller::SyncNativeHosts() {
  State& st = State::Get();
  const char* home = getenv("HOME");
  if (!home || !*home) return;
  std::map<std::string, NativeExt> before;
  before.swap(native_exts_);
  bool agents = cdp_on_ && AgentScreenMode() != "off";
  for (const auto& sp : st.spaces)
    for (const auto& [id, path] : SpaceExtensions(sp.id)) {
      auto& e = native_exts_[id];
      e.path = path;
      e.agents |= agents && sp.agents;
    }
  auto allowed = Ids(st.settings.native_allowed), asked = Ids(st.settings.native_asked);
  bool forgot = false;  // Removed from every space: installed again, it asks again.
  for (const auto& [id, e] : before)
    if (!native_exts_.count(id) && allowed.erase(id) + asked.erase(id) > 0) {
      st.settings.native_allowed = Join(allowed);
      st.settings.native_asked = Join(asked);
      forgot = true;
    }
  native_hosts::Options o;
  o.on = st.settings.chrome_native_hosts;
  o.own = st.Dir() + "/NativeMessagingHosts";
  o.engine = kEngineHosts;
  o.sources = {std::string(home) + "/Library/Application Support/Google/Chrome/NativeMessagingHosts", "/Library/Google/Chrome/NativeMessagingHosts"};
  o.parse = ParseManifest;
  o.allow = [&](const std::string& id) {
    auto it = native_exts_.find(id);
    return it != native_exts_.end() && (!it->second.agents || allowed.count(id));
  };
  auto r = native_hosts::Sync(o);
  for (const auto& s : r.skipped)
    if (native_skipped_.insert(s).second) LOG(WARNING) << "Desktop app manifest skipped: " << s;
  native_apps_.clear();
  std::set<std::string> may;
  for (const auto& h : r.hosts)
    for (const auto& id : h.ids)
      if (native_exts_.count(id)) {
        native_apps_[id].insert(h.description);
        if (o.on && o.allow(id)) may.insert(id);
      }
  // No longer allowed: what is still connected ends too.
  for (const auto& id : may) native_may_.erase(id);
  StopHosts(native_may_);
  native_may_ = may;
  // Kept until quit: an app that was connected may still be running.
  size_t had = native_ids_.size() + native_any_;
  native_ids_.insert(r.ids.begin(), r.ids.end());
  native_any_ |= r.any;
  if (native_ids_.size() + native_any_ != had && cdp_detach_hidden_) cdp_detach_hidden_();
  if (forgot) SaveSoon();
  if (!o.on) return;
  for (const auto& [id, apps] : native_apps_)
    if (native_exts_[id].agents && !allowed.count(id) && asked.insert(id).second) {
      st.settings.native_asked = Join(asked);
      ShowHint(ExtensionName(id) + " can connect to its desktop app: Settings > Extensions");
      SaveSoon();
      break;  // One at a time; the next sync names the next.
    }
}

std::string Controller::ExtensionName(const std::string& id) {
  auto it = native_exts_.find(id);
  if (it == native_exts_.end()) return id;
  for (const auto& sp : State::Get().spaces) {
    auto v = CefParseJSON(ExtensionsJson(sp.id, false), JSON_PARSER_RFC);
    auto list = v ? v->GetList() : nullptr;
    for (size_t i = 0; list && i < list->GetSize(); ++i)
      if (list->GetDictionary(i)->GetString("id") == id) return list->GetDictionary(i)->GetString("name");
  }
  auto m = ParseDict(native_hosts::ReadAll(it->second.path + "/manifest.json"));
  std::string name = m ? m->GetString("name").ToString() : "";
  return name.empty() || Has(name, "__MSG_") ? id : name;
}

// {supported, apps: [{id, name, app, on}]}: extensions in a space open to agents whose app registered with Chrome.
std::string Controller::NativeAppsJson() {
  SyncNativeHosts();
  auto allowed = Ids(State::Get().settings.native_allowed);
  auto out = CefDictionaryValue::Create();
  auto apps = CefListValue::Create();
  out->SetBool("supported", true);
  for (const auto& [id, names] : native_apps_) {
    if (!native_exts_[id].agents) continue;
    auto d = CefDictionaryValue::Create();
    d->SetString("id", id);
    d->SetString("name", ExtensionName(id));
    std::string app;
    for (const auto& n : names) app += (app.empty() ? "" : ", ") + n;
    d->SetString("app", app);
    d->SetBool("on", allowed.count(id) > 0);
    apps->SetDictionary(apps->GetSize(), d);
  }
  out->SetList("apps", apps);
  auto v = CefValue::Create();
  v->SetDictionary(out);
  return CefWriteJSON(v, JSON_WRITER_DEFAULT);
}

bool Controller::SetNativeAllowed(const std::string& id, bool on) {
  if (on && !native_apps_.count(id)) return false;
  auto allowed = Ids(State::Get().settings.native_allowed);
  if (on) allowed.insert(id);
  else allowed.erase(id);
  State::Get().settings.native_allowed = Join(allowed);
  SaveSoon();
  return true;
}

// Pages agents don't get: those of an extension with a desktop app, and the ones that manage or inspect extensions.
bool Controller::NativeReachGuarded(const std::string& url) {
  if (Has(url, kExt)) return native_ids_.count(url.substr(sizeof kExt - 1, 32)) > 0;
  return native_any_ && (Has(url, "chrome://extensions") || Has(url, "devtools://"));
}

// chrome://extensions always loads in a tab of its own, never in one that showed something else.
bool Controller::ExtensionsPageNavigation(CefRefPtr<CefBrowser> browser, const std::string& url) {
  if (!native_any_ || !Has(url, "chrome://extensions")) return false;
  Tab* t = FindTabByBrowser(browser);
  Space* sp = t && !t->ghost ? State::Get().FindSpace(t->space) : nullptr;
  std::string from = browser->GetMainFrame()->GetURL();
  if (!sp || !sp->agents || !cdp_on_ || AgentScreenMode() == "off" || from.empty() || Has(from, "chrome://extensions")) return false;
  if (!t->driven)
    CefPostTask(TID_UI, base::BindOnce([](std::string u, int space) { Controller::Get()->NewTab(u, true, false, 0, space); }, url, sp->id));
  return true;
}
#else
void Controller::WatchExtensions(int) {}
void Controller::NativeHostsSoon() {}
void Controller::NativeHostsIfChanged() {}
void Controller::SyncNativeHosts() {}
std::string Controller::NativeAppsJson() { return "{\"supported\":false,\"apps\":[]}"; }
bool Controller::SetNativeAllowed(const std::string&, bool) { return false; }
bool Controller::NativeReachGuarded(const std::string&) { return false; }
bool Controller::ExtensionsPageNavigation(CefRefPtr<CefBrowser>, const std::string&) { return false; }
#endif

}  // namespace roar
