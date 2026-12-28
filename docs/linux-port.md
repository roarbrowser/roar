# The Linux port

Roar on Linux x86_64: one executable beside CEF's `libcef.so`, CEF's Linux layout
(like cefsimple), no app bundle, no helper apps. The counterpart of the Windows port
(`docs/windows-port.md`): the stock CDN CEF unless you build the patched one, the same stubs where a Mac or Windows
service has no counterpart.

## Build

```sh
sudo apt install cmake ninja-build g++ libx11-dev libssl-dev libsqlite3-dev   # + xvfb to run it
scripts/build-linux.sh          # fetches the pinned CEF into third_party/cef-linux, builds build/src/Release/Roar
cd mcp && bun install           # roar-mcp.mjs imports the PATCHED chrome-devtools-mcp
```

`mcp/node_modules` needs **bun**, not npm: `package.json` carries a `patchedDependencies`
entry (bun.lock too) that adds Roar's `roarDomains.js` to chrome-devtools-mcp, and npm
ignores it, leaving roar-mcp.mjs with a missing import.

`scripts/fetch-cef-linux.sh` pins the same CEF release the Mac and Windows ports use
(158.0.7 / Chromium 158.0.8127.108, `linux64_minimal`). The data dir is
`$XDG_DATA_HOME/Roar` (or `~/.local/share/Roar`), as on every platform beside macOS and
Windows (`state.cc` `MainDir`).

### The patched CEF (agents' `new_page`)

On stock CEF `new_page` fails with "Failed to create a page for context (id = undefined)": the
new CDP target is announced as type `other`, and puppeteer never looks at it again when it
turns into a `page`. Four of the patches in `scripts/cef-patches` fix that and open the page as
a real Roar tab. Build them into CEF once, then build Roar against the result:

```sh
scripts/build-cef-linux.sh      # hours; 60 GB in ~/cef-src-linux; JOBS=4 to go easy on the machine
ROAR_CEF_LINUX_ARCHIVE=~/cef-src-linux/package/<name>_patched.tar.bz2 scripts/build-linux.sh
scripts/test-linux-new-page.sh  # new_page, its screenshot, hidden tabs
```

- `use_sysroot=true` compiles against Chromium's own Debian sysroot, so the build machine needs
  no `-dev` packages and no feature has to be switched off (`use_kerberos`, `use_cups`).
- `libcef_dll/libcef.lst`, the linker's version script, hides every symbol but `cef_*`. The
  script adds `roar_*`; without it the patches are in and `dlsym` still finds no hook.
- A later `scripts/build-linux.sh` keeps the CEF that is in `third_party/cef-linux`. Deleting
  that folder brings stock back, and with it the `new_page` failure.
- A tab opened unshown needs `CefWindow::Show` once (`Controller::OnTabWindowCreated`, Linux
  only): mapping its X window alone leaves the compositor off and a screenshot never returns.

## Running

Roar's `--headless` is its hidden mode, not Chrome's headless (the switch is removed in
`browser_app.cc`), so the windows are real X windows: run it under Xvfb when there is no
desktop. A systemd pair that works headless (this is how eoao runs it):

```ini
# roar-xvfb.service
[Service]
ExecStart=/usr/bin/Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp
Restart=always

# roar.service
[Service]
Environment=DISPLAY=:99
After=roar-xvfb.service
BindsTo=roar-xvfb.service
ExecStart=/path/to/build/src/Release/Roar --disable-gpu
Restart=always
```

`--disable-gpu` matters on a GPU-less host: the GPU process stack-smashes under Xvfb with
this CEF/glibc combination ("GPU process isn't usable. Goodbye."), and the flag silences it
with no visible loss (a Roar with no desktop has nothing to accelerate anyway).

Two startup traps found on eoao, both fixed in the tree:

- The build's RPATH starts with `.` (the working directory), and libcef's asset-path
  override (`OverrideAssetPath`, a dladdr of libcef.so) points `DIR_ASSETS` at whichever
  libcef.so the loader picked. A service started in `/` loaded libcef from the CEF build
  tree, whose `Release/` has no `icudtl.dat`, so `InitializeICU` trapped. `src/linux/
  CMakeLists.txt` now pins `BUILD_RPATH`/`INSTALL_RPATH` to `$ORIGIN`, where the build
  copies libcef.so next to `icudtl.dat` and the `.pak` files.
- `main.cc` pins `CefSettings.resources_dir_path` to the executable's directory for the
  same reason (it is a no-op with the stock CDN CEF, which overrides the asset path from
  dladdr anyway, but it keeps the setting honest if a patched CEF lands).

CDP listens on 127.0.0.1:9222 (Chromium's devtools server binds loopback only), with the
port in `<data>/cdp-port` and the launch token in `<data>/cdp-token` as everywhere else.
Agents in containers reach it through whatever bridges the host loopback (socat on the
docker gateways on eoao, port 19222): point `ROAR_MCP_CDP_HOST` at the gateway IP, not at
`host.docker.internal` — CDP echoes the Host header into the ws:// URLs it hands clients
and rejects a hostname there, so an IP keeps them usable inside the container.

## What the Linux CEF does not have

The Mac CEF is a source build carrying Roar's patches (`scripts/cef-patches`). The stock
CDN CEF has none of them, and the patched Linux build only the four for `new_page`, so
`controller.cc` finds no other `roar_*` symbols at runtime and:

- **No CDP token gate**: every client may connect; `<data>/cdp-token` is still written and
  `agent.hello` still checks it, so roar-mcp works unchanged.
- **No target or worker filter**: CDP clients see every target, and ghost tabs and spaces
  are not hidden from agents.
- **No H.264/AAC decoders** (the codec situation is the Windows port's): YouTube's VP9/AV1
  plays, H.264-only sites don't.

## What is stubbed (src/linux/platform.cc)

Window plumbing that needs a desktop: `InstallMenu`, `InstallStatusItem`, `PopupMenu`
(and with it `ChooseLookback`), `ChooseFolder`, `SetSplitDivider`, `SetPaneNav`,
`SetDrivenFrame`, `AddBackdrop`, `SetFloating` (raises instead), `SetIgnoresMouse`,
`SetSidebarButton`, `SetDockBadge`, notifications (logged), the updater (none: the
releases page is the channel), `SafariBookmarksJson`, `OpenFullDiskAccessSettings`,
`QuarantineDownload`, `ConfirmDownload` (allows without asking), `BundleBuild`.
`AppActive`, `IsFullScreen`/`SetFullScreen`, `AttachChild`/`DetachChild`, `PaintHidden`,
`HideApp`, `CopyText` (X11 clipboard with a polling selection owner), `MoveToTrash`
(freedesktop), `SecretGet`/`Set`/`Has` (a 0600 JSON file in the data dir), `SpawnStream`
(fork/exec with pipes), the `gh` and `claude` helpers and the XDG default-browser queries
are implemented for real.

`RoarMcp` runs a `roar-mcp` wrapper beside the executable: `scripts/build-linux.sh`
installs one (`node` over `mcp/roar-mcp.mjs`). `roar-mcp.mjs` itself is cross-platform:
the Linux data dir, `ROAR_MCP_CDP_HOST` for a CDP that is not on loopback, and the
executable path for relaunching a down Roar (`ROAR_BIN`).