// Linux entry point. One Roar executable serves as browser and every subprocess (CEF's
// Linux model), so there is no separate helper app. Mirrors src/mac/main.mm and src/win/main.cc.
#include <unistd.h>

#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "include/cef_app.h"
#include "include/cef_parser.h"

#include "action_watch.h"
#include "backup.h"
#include "ext_copy.h"
#include "browser_app.h"
#include "platform.h"
#include "shared.h"
#include "state.h"

namespace fs = std::filesystem;

namespace {

// Chrome style starts the global context in Local State's last-used profile, which a
// ghost or Space context can claim; space 0 must stay Default (see src/mac/main.mm).
void ResetLastUsedProfile(const fs::path& root) {
  fs::path local_state = root / "Local State";
  std::ifstream in(local_state, std::ios::binary);
  if (!in) return;
  std::stringstream ss;
  ss << in.rdbuf();
  in.close();
  CefRefPtr<CefValue> json = CefParseJSON(ss.str(), JSON_PARSER_RFC);
  auto dict = json ? json->GetDictionary() : nullptr;
  auto profile = dict ? dict->GetDictionary("profile") : nullptr;
  if (!profile || profile->GetString("last_used") == "Default") return;
  profile->SetString("last_used", "Default");
  auto active = CefListValue::Create();
  active->SetString(0, "Default");
  profile->SetList("last_active_profiles", active);
  std::ofstream(local_state, std::ios::binary) << CefWriteJSON(json, JSON_WRITER_DEFAULT).ToString();
}

}  // namespace

int main(int argc, char** argv) {
  CefMainArgs main_args(argc, argv);
  // Subprocesses (renderer, GPU, utility) exit here.
  CefRefPtr<roar::RendererApp> renderer(new roar::RendererApp());
  int code = CefExecuteProcess(main_args, renderer, nullptr);
  if (code >= 0) return code;

  for (int i = 1; i < argc; ++i)
    if (!strncmp(argv[i], "--instance=", 11) && argv[i][11]) setenv("ROAR_INSTANCE", argv[i] + 11, 1);
  roar::action_watch::PrepareMain();

  CefSettings settings;
  // TODO(linux): the sandbox needs a setuid CEF sandbox helper and CefScopedSandboxInfo here.
  settings.no_sandbox = true;
  std::string data_dir = roar::State::Get().Dir();
  for (int n = 2; !roar::platform::ClaimInstance(data_dir); ++n) {
    if (getenv("ROAR_DATA_DIR") || n > 50) return 0;
    setenv("ROAR_INSTANCE", std::to_string(n).c_str(), 1);
    data_dir = roar::State::Get().Dir();
  }
  // A restore staged by Settings > Backup goes in now, before any profile is open.
  roar::backup::ApplyPendingRestore(roar::backup::P(data_dir));
  // So does a copy of extensions between spaces (Settings > Extensions).
  roar::ext_copy::ApplyPending(roar::backup::P(data_dir));
  if (roar::platform::CdpEnabled()) settings.remote_debugging_port = roar::platform::CdpPort();

  fs::path root = fs::u8path(data_dir);
  std::error_code ec;
  fs::remove_all(root / "Default" / "Sessions", ec);
  ResetLastUsedProfile(root);
  for (const auto& e : fs::directory_iterator(root, ec)) {
    std::string name = e.path().filename().string();
    if (name.rfind("Ghost-", 0) == 0) fs::remove_all(e.path(), ec);
    else if (name.rfind("Space-", 0) == 0) fs::remove_all(e.path() / "Sessions", ec);
  }
  CefString(&settings.root_cache_path) = data_dir;
  // Resources (icudtl.dat, .pak files) live beside the executable, CEF's Linux layout. Set
  // the path explicitly: Chromium's fallback probes the working directory, and a service
  // started from / traps on the ICU data before the browser ever comes up.
  CefString(&settings.resources_dir_path) = roar::platform::ResourcePath("");
  // roar.log: what Send Diagnostics attaches. One rotation keeps it small.
  if (fs::file_size(root / "roar.log", ec) > (2u << 20) && !ec)
    fs::rename(root / "roar.log", root / "roar.log.old", ec);
  CefString(&settings.log_file) = (root / "roar.log").string();
  settings.log_severity = LOGSEVERITY_WARNING;
  settings.persist_session_cookies = true;

  CefRefPtr<roar::BrowserApp> app(new roar::BrowserApp());
  if (!CefInitialize(main_args, settings, app.get(), nullptr)) return CefGetExitCode();
  // Test and scratch instances (own data dir or instance number) never update the installed app.
  CefRunMessageLoop();
  CefShutdown();
  return 0;
}