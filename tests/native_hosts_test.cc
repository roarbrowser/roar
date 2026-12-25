// Standalone check for native_hosts.h: scripts/test-native-hosts.sh
#include <cstdio>

#include "native_hosts.h"

using namespace roar::native_hosts;
static int failures = 0;
static void Check(bool ok, const char* what) {
  if (!ok) ++failures;
  std::printf("%s %s\n", ok ? "ok  " : "FAIL", what);
}

// Reads the flat manifests this test writes; the app uses CEF's JSON parser.
static std::optional<Manifest> ParseFlat(const std::string& t) {
  if (t.empty() || t[0] != '{' || t.find('}') == std::string::npos) return std::nullopt;
  auto str = [&](const std::string& key) {
    size_t a = t.find("\"" + key + "\":\"");
    if (a == std::string::npos) return std::string();
    a += key.size() + 4;
    return t.substr(a, t.find('"', a) - a);
  };
  Manifest m{str("name"), str("description"), str("type"), str("path"), {}};
  size_t a = t.find('['), b = t.find(']');
  for (size_t p = a; a != std::string::npos && (p = t.find('"', p)) < b;) {
    size_t e = t.find('"', p + 1);
    m.origins.push_back(t.substr(p + 1, e - p - 1));
    p = e + 1;
  }
  return m;
}

int main() {
  umask(022);
  fs::path dir = fs::temp_directory_path() / ("roar-native-hosts-" + std::to_string(getpid()));
  fs::path user = dir / "user", system = dir / "system", own = dir / "data" / "NativeMessagingHosts", engine = dir / "engine", app = dir / "app";
  for (const auto& d : {user, system, engine}) fs::create_directories(d);
  auto put = [](const fs::path& p, const std::string& t) { std::ofstream(p, std::ios::binary | std::ios::trunc) << t; };
  put(app, "x");
  const std::string A(32, 'a'), B(32, 'b'), C(32, 'c');
  auto text = [&](const std::string& name, const std::vector<std::string>& ids, const std::string& desc = "App", std::string path = "") {
    Manifest m{name, desc, "stdio", path.empty() ? app.string() : path, {}};
    std::string t = Render(m, ids);
    return "{" + t.substr(sizeof kMark - 1);  // As an app writes it, without Roar's mark.
  };
  std::set<std::string> allowed = {A};
  Options o{true, own.string(), engine.string(), {user.string(), system.string()}, ParseFlat, [&](const std::string& id) { return allowed.count(id) > 0; }};
  auto mine = [&](const std::string& h) { return ReadAll((own / (h + ".json")).string()); };
  auto there = [&](const std::string& h) { return fs::exists(fs::symlink_status(own / (h + ".json"))); };

  put(user / "org.app.json", text("org.app", {A, B}));
  auto r = Sync(o);
  Check(IsCopy((own / "org.app.json").string()), "a manifest is copied");
  Check(mine("org.app").find(A) != std::string::npos && mine("org.app").find(B) == std::string::npos, "the copy names only extensions that may connect");
  Check(r.any && r.ids == std::set<std::string>{A} && r.hosts.size() == 1 && r.hosts[0].ids.size() == 2, "the result names who connects and who could");
  auto before = fs::last_write_time(own / "org.app.json");
  Sync(o);
  Check(fs::last_write_time(own / "org.app.json") == before, "nothing is rewritten when nothing changed");
  allowed = {A, B};
  Sync(o);
  Check(mine("org.app").find(B) != std::string::npos, "allowing another extension updates the copy");
  put(user / "org.app.json", text("org.app", {A}, "New"));
  Sync(o);
  Check(mine("org.app").find("New") != std::string::npos, "a changed manifest updates the copy");
  allowed = {};
  r = Sync(o);
  Check(!there("org.app") && !r.any && r.ids.empty(), "no extension that may connect: no copy");
  allowed = {A};
  Sync(o);
  fs::remove(user / "org.app.json");
  Sync(o);
  Check(!there("org.app"), "the copy goes with the app's manifest");

  const std::string theirs = text("org.app", {C}, "Own");
  put(user / "org.app.json", text("org.app", {A}));
  put(own / "org.app.json", theirs);
  r = Sync(o);
  Check(mine("org.app") == theirs && r.ids.count(C), "an app's own file wins and stays");
  put(own / "org.app.json", "{broken");
  Sync(o);
  Check(mine("org.app") == "{broken", "also when it is broken");
  fs::remove(own / "org.app.json");
  fs::create_symlink(dir / "gone", own / "org.app.json");
  Sync(o);
  Check(fs::is_symlink(fs::symlink_status(own / "org.app.json")), "a dangling link counts as the app's own");
  fs::remove(own / "org.app.json");
  Sync(o);
  put(own / "org.app.json", theirs);  // The app starts to support Roar.
  o.on = false;
  Sync(o);
  Check(mine("org.app") == theirs, "an app that overwrote a copy owns it, also with the setting off");
  o.on = true;
  Check(!WriteNew((own / "org.app.json").string(), "x") && mine("org.app") == theirs, "a new copy never replaces a file");
  fs::remove(own / "org.app.json");

  put(system / "org.app.json", text("org.app", {A}, "System"));
  Sync(o);
  Check(mine("org.app").find("\"App\"") != std::string::npos, "Chrome's user folder comes before its system folder");
  put(user / "org.app.json", "{broken");
  Sync(o);
  Check(mine("org.app").find("System") != std::string::npos, "a broken manifest gives way to the next folder's");
  put(engine / "org.app.json", text("org.app", {B}));
  r = Sync(o);
  Check(!there("org.app") && r.ids == std::set<std::string>{B}, "a host in the engine's system folder needs no copy");
  fs::remove(engine / "org.app.json");
  Sync(o);
  put(own / "other.json", theirs);
  o.on = false;
  r = Sync(o);
  Check(!there("org.app") && there("other"), "setting off removes the copies and nothing else");
  Check(r.hosts.size() == 1, "setting off still lists what it found");
  o.on = true;
  fs::remove(own / "other.json");
  fs::remove(system / "org.app.json");
  fs::remove(user / "org.app.json");

  auto refused = [&](const std::string& file, const std::string& t, const char* what, int mode = 0644) {
    fs::path p = user / file;
    put(p, t);
    chmod(p.c_str(), static_cast<mode_t>(mode));
    auto res = Sync(o);
    Check(res.hosts.empty() && !res.any && res.skipped.size() == 1, what);
    fs::remove(p);
  };
  refused("Bad.Name.json", text("Bad.Name", {A}), "refused: a bad host name");
  refused("org..app.json", text("org..app", {A}), "refused: an empty part in the name");
  refused("org.app.json", text("org.app", {A}, std::string(kMaxBytes, 'x')), "refused: too large");
  refused("org.app.json", text("org.app", {A}), "refused: others can change it", 0666);
  refused("org.app.json", "{\"name\":", "refused: broken JSON");
  refused("org.app.json", text("org.other", {A}), "refused: names another host");
  refused("org.app.json", text("org.app", {A}, "App", "bin/app"), "refused: a relative program");
  refused("org.app.json", text("org.app", {A}, "App", (dir / "gone").string()), "refused: a missing program");
  refused("org.app.json", text("org.app", {}), "refused: names no extension");
  refused("org.app.json", text("org.app", {"*"}), "refused: a wildcard");
  std::string t = text("org.app", {A});
  t.replace(t.find("stdio"), 5, "other");
  refused("org.app.json", t, "refused: an unknown type");

  Check(Quote("a\"\\\n") == "\"a\\\"\\\\\\u000a\"", "text is escaped");
  fs::remove_all(dir);
  std::printf(failures ? "%d failed\n" : "all passed\n", failures);
  return failures ? 1 : 0;
}
