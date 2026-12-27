// Linux implementation of src/platform.h. Modelled on src/win/platform.cc: the same stock CEF,
// the same stubs where a Mac or Windows service has no counterpart, and Xlib where the window
// plumbing matters (CEF window handles are X windows on Linux). See docs/linux-port.md for what
// is stubbed and why. Strings in the interface are UTF-8 throughout.
#include <dlfcn.h>
#include <fcntl.h>
#include <pwd.h>
#include <signal.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <time.h>
#include <unistd.h>

#include <X11/Xatom.h>
#include <X11/Xlib.h>

#include <openssl/sha.h>

#include <chrono>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <regex>
#include <set>
#include <sstream>
#include <thread>
#include <vector>

#include "platform.h"

#include "include/base/cef_callback.h"
#include "include/cef_parser.h"
#include "include/cef_task.h"
#include "include/wrapper/cef_closure_task.h"

#include "atomic_write.h"
#include "garden_parse.h"
#include "state.h"

namespace fs = std::filesystem;

namespace roar::platform {
namespace {

void OnUi(base::OnceClosure closure) { CefPostTask(TID_UI, std::move(closure)); }

std::string SelfExe() {
  char path[4096];
  ssize_t n = readlink("/proc/self/exe", path, sizeof path - 1);
  return n > 0 ? std::string(path, n) : "";
}

std::string ExeDir() {
  std::string self = SelfExe();
  return self.empty() ? "." : fs::path(self).parent_path().string();
}

// Shell-quotes |s| for /bin/sh -c.
std::string Quote(const std::string& s) {
  std::string q = "'";
  for (char c : s) {
    if (c == '\'') q += "'\\''";
    else q += c;
  }
  return q + "'";
}

// The first |name| on PATH, else "".
std::string Which(const std::string& name) {
  const char* path = getenv("PATH");
  if (!path) return "";
  std::stringstream ss(path);
  std::string dir;
  while (std::getline(ss, dir, ':')) {
    if (dir.empty()) dir = ".";
    if (access((dir + "/" + name).c_str(), X_OK) == 0) return dir + "/" + name;
  }
  return "";
}

// Runs |exe| with |args| hidden, waits, and returns its exit code (-1 if it never started).
// |out| gets stdout, |err| stderr; either may be null (the pipe still drains).
int RunTool(const std::string& exe, const std::vector<std::string>& args, std::string* out, std::string* err) {
  int out_fd[2], err_fd[2];
  if (pipe(out_fd)) return -1;
  if (pipe(err_fd)) {
    close(out_fd[0]), close(out_fd[1]);
    return -1;
  }
  pid_t pid = fork();
  if (pid < 0) {
    close(out_fd[0]), close(out_fd[1]), close(err_fd[0]), close(err_fd[1]);
    return -1;
  }
  if (pid == 0) {
    dup2(out_fd[1], 1), dup2(err_fd[1], 2);
    close(out_fd[0]), close(out_fd[1]), close(err_fd[0]), close(err_fd[1]);
    std::vector<char*> argv;
    argv.push_back(const_cast<char*>(exe.c_str()));
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);
    execvp(exe.c_str(), argv.data());
    _exit(127);
  }
  close(out_fd[1]), close(err_fd[1]);
  auto drain = [](int fd, std::string* to) {
    char buf[4096];
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf)) > 0)
      if (to) to->append(buf, n);
    close(fd);
  };
  std::thread e(drain, err_fd[0], err);
  drain(out_fd[0], out);
  e.join();
  int status = 1;
  waitpid(pid, &status, 0);
  return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

bool PortFree(int port) {
  int s = socket(AF_INET, SOCK_STREAM, 0);
  if (s < 0) return false;
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  bool ok = bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0;
  close(s);
  return ok;
}

int IgnoreXError(Display*, XErrorEvent*) { return 0; }

Display* Dpy() {
  static Display* dpy = [] {
    Display* d = XOpenDisplay(nullptr);
    if (d) XSetErrorHandler(IgnoreXError);  // Stale window handles after a tab closes.
    return d;
  }();
  return dpy;
}

Window W(WindowHandle handle) { return static_cast<Window>(handle); }

double NowMs() {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// Every window StyleWindow has seen, so HideApp can unmap them without a window-manager query.
std::vector<WindowHandle> g_windows;

// Hidden tab windows PaintHidden has mapped, with their paint deadline (ms since boot).
std::map<WindowHandle, double> g_paint;
bool g_paint_ticking = false;

// The CLIPBOARD owner window CopyText created, and the text it serves.
struct Clip {
  Window win = 0;
  std::string text;
};
Clip* g_clip = nullptr;

// Matches state.cc's MainDir: the XDG data home.
std::string MainDataDir() {
  const char* xdg = getenv("XDG_DATA_HOME");
  std::string base;
  if (xdg && *xdg)
    base = xdg;
  else {
    const char* h = getenv("HOME");
    if (!h || !*h) {
      const passwd* pw = getpwuid(getuid());
      h = pw && pw->pw_dir ? pw->pw_dir : "";
    }
    base = std::string(h) + "/.local/share";
  }
  return base + "/Roar";
}

bool InstanceRunning(const std::string& dir) {
  int fd = open((dir + "/lock").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  if (fd < 0) return false;
  bool running = flock(fd, LOCK_EX | LOCK_NB) != 0;
  close(fd);
  return running;
}

}  // namespace

std::string ResourcePath(const std::string& relative) { return ExeDir() + "/" + relative; }

std::string ReadResource(const std::string& relative) {
  std::ifstream f(fs::path(ResourcePath(relative)), std::ios::binary);
  std::stringstream ss;
  ss << f.rdbuf();
  return ss.str();
}

std::string RandomToken() {
  unsigned char bytes[16] = {};
  std::ifstream f("/dev/urandom", std::ios::binary);
  f.read(reinterpret_cast<char*>(bytes), sizeof bytes);
  std::string hex;
  char buf[3];
  for (unsigned char b : bytes) {
    snprintf(buf, sizeof buf, "%02x", b);
    hex += buf;
  }
  return hex;
}

std::string SafariBookmarksJson() { return ""; }  // No Safari on Linux.

// Chromium hashes the path for unpacked extensions (extensions/common/id_util.cc): the
// SHA-256 of the path's bytes, first 128 bits as a-p.
std::string UnpackedExtensionId(const std::string& path) {
  unsigned char digest[SHA256_DIGEST_LENGTH];
  SHA256(reinterpret_cast<const unsigned char*>(path.data()), path.size(), digest);
  std::string id;
  for (int i = 0; i < 16; ++i) {
    id += static_cast<char>('a' + (digest[i] >> 4));
    id += static_cast<char>('a' + (digest[i] & 15));
  }
  return id;
}

std::string InstanceName() {
  const char* env = getenv("ROAR_INSTANCE");
  return env ? env : "";
}

int CdpPort() {
  static int port = [] {
    const char* env = getenv("ROAR_CDP_PORT");
    if (int p = env ? atoi(env) : 0; p > 0) return p;
    if (InstanceName().empty()) return 9222;
    for (int p = 9333; p < 9500; ++p)
      if (p != 9444 && PortFree(p)) return p;
    return 0;
  }();
  return port;
}

bool CdpEnabled() {
  static bool on = [] {
    if (getenv("ROAR_CDP_PORT") || Headless()) return true;
    std::ifstream f(fs::path(State::Get().Dir() + "/state.json"), std::ios::binary);
    std::stringstream ss;
    ss << f.rdbuf();
    // Read before CefInitialize, straight from state.json: CDP is on unless the person closed
    // it with the cdpOpen dot, as on macOS. shortcut: substring match, upgraded with State.
    return ss.str().find("\"cdpOpen\":false") == std::string::npos;
  }();
  return on;
}

void RelaunchAfterExit(const std::string& wipe_dir) {
  // A detached shell waits for this pid to go, then starts this executable again with its
  // arguments; |wipe_dir| (Reset Roar) is deleted in between.
  std::string self = SelfExe();
  std::ifstream cmdline("/proc/self/cmdline", std::ios::binary);
  std::string all((std::istreambuf_iterator<char>(cmdline)), std::istreambuf_iterator<char>());
  std::vector<std::string> argv;
  std::string cur;
  for (char c : all) {
    if (c == 0) {
      if (!cur.empty()) argv.push_back(cur);
      cur.clear();
    } else
      cur += c;
  }
  std::string script = "while kill -0 " + std::to_string(getpid()) + " 2>/dev/null; do sleep 0.3; done; ";
  if (!wipe_dir.empty()) script += "rm -rf " + Quote(wipe_dir) + "; ";
  script += "exec " + Quote(self);
  for (size_t i = 1; i < argv.size(); ++i) script += " " + Quote(argv[i]);
  if (fork() == 0) {
    setsid();
    execl("/bin/sh", "sh", "-c", script.c_str(), static_cast<char*>(nullptr));
    _exit(1);
  }
}

// Established TCP connections to our CDP port, counted from /proc (one per connected client).
int CdpClientCount() {
  int port = CdpPort(), count = 0;
  for (const char* file : {"/proc/net/tcp", "/proc/net/tcp6"}) {
    std::ifstream in(file);
    std::string line;
    while (std::getline(in, line)) {
      std::istringstream fields(line);
      std::string sl, local, remote, state;
      if (!(fields >> sl >> local >> remote >> state)) continue;
      size_t colon = local.rfind(':');
      if (colon == std::string::npos) continue;
      if (state == "01" && strtol(local.substr(colon + 1).c_str(), nullptr, 16) == port) ++count;
    }
  }
  return count;
}

// TODO(linux): notify-send (or the notification portal) once a desktop session owns the
// notifications; logs until then.
void Notify(const std::string& title, const std::string& body, const std::string& id) {
  fprintf(stderr, "Roar notification [%s]: %s: %s\n", id.c_str(), title.c_str(), body.c_str());
}
void Unnotify(const std::string& id) {}

// TODO(linux): a tray icon's badge count.
void SetDockBadge(int count) {}

bool AppActive() {
  Display* dpy = Dpy();
  if (!dpy) return false;
  Window root = RootWindow(dpy, 0);
  Atom prop = XInternAtom(dpy, "_NET_ACTIVE_WINDOW", False);
  Atom pid_prop = XInternAtom(dpy, "_NET_WM_PID", False);
  Atom type = 0;
  int fmt = 0;
  unsigned long items = 0, after = 0;
  unsigned char* data = nullptr;
  bool active = false;
  if (XGetWindowProperty(dpy, root, prop, 0, 1, False, XA_WINDOW, &type, &fmt, &items, &after, &data) == Success &&
      items > 0 && data) {
    Window w = *reinterpret_cast<Window*>(data);
    XFree(data);
    data = nullptr;
    if (w && XGetWindowProperty(dpy, w, pid_prop, 0, 1, False, XA_CARDINAL, &type, &fmt, &items, &after, &data) ==
                Success &&
        items > 0 && data && *reinterpret_cast<unsigned long*>(data) == static_cast<unsigned long>(getpid()))
      active = true;
  }
  if (data) XFree(data);
  return active;
}

// xdg-mime knows the default handler for https once a roar.desktop is installed; without one
// (the usual headless case) Roar is never the default.
bool IsDefaultBrowser() {
  std::string xdg = Which("xdg-mime");
  if (xdg.empty()) return false;
  std::string out;
  RunTool(xdg, {"default", "x-scheme-handler/https"}, &out, nullptr);
  for (char& c : out)
    if (c == '\n' || c == '\r') c = ' ';
  while (!out.empty() && out.back() == ' ') out.pop_back();
  size_t at = out.rfind('/');
  return (at == std::string::npos ? out : out.substr(at + 1)) == "roar.desktop";
}

void MakeDefaultBrowser(std::function<void()> done) {
  std::string xdg = Which("xdg-settings");
  if (!xdg.empty()) RunTool(xdg, {"set", "default-web-browser", "roar.desktop"}, nullptr, nullptr);
  if (done) done();
}

bool ClaimInstance(const std::string& dir) {
  std::error_code ec;
  fs::create_directories(fs::path(dir), ec);
  int fd = open((dir + "/lock").c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  if (fd < 0) return false;
  if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
    close(fd);
    return false;
  }
  // Never closed: the lock lives as long as this process, like the macOS flock.
  static std::vector<int> held;
  held.push_back(fd);
  std::ofstream(dir + "/cdp-port") << CdpPort() << "\n";
  return true;
}

void LaunchInstance() {
  std::string name;
  for (int n = 2;; ++n)
    if (!InstanceRunning(MainDataDir() + "-" + (name = std::to_string(n)))) break;
  std::string self = SelfExe();
  if (fork() == 0) {
    setsid();
    execl(self.c_str(), "Roar", ("--instance=" + name).c_str(), static_cast<char*>(nullptr));
    _exit(1);
  }
}

// No global menu bar on Linux without a desktop theme; shortcuts go through Controller::OnKey.
void InstallMenu() {}

bool Headless() {
  std::ifstream cmdline("/proc/self/cmdline", std::ios::binary);
  std::string all((std::istreambuf_iterator<char>(cmdline)), std::istreambuf_iterator<char>());
  bool headless = false;
  std::string cur;
  auto check = [&headless](const std::string& arg) {
    if (arg == "--headless" || arg.rfind("--headless=", 0) == 0) headless = true;
  };
  for (char c : all) {
    if (c == 0) {
      check(cur);
      cur.clear();
    } else
      cur += c;
  }
  check(cur);
  return headless;
}

bool OwnerDevice() { return false; }  // Mac only (platform.h).

// TODO(linux): a Shell_NotifyIconW-style tray item with Show/Quit (the macOS menu bar item).
void InstallStatusItem() {}

void HideApp() {
  Display* dpy = Dpy();
  if (!dpy) return;
  for (WindowHandle w : g_windows) XUnmapWindow(dpy, W(w));
  XSync(dpy, False);
}

// The shell's Show sidebar button is a CefLabelButton (Controller::Start); nothing native here.
void SetSidebarButton(WindowHandle window, bool visible) {}

// Tab windows stay top-level (the controller places them); attaching raises one above its
// parent instead of macOS' child windows. Xlib has no owner stacking, and this usually runs
// under Xvfb, where no window manager reorders anything anyway.
void AttachChild(WindowHandle parent, WindowHandle child) {
  g_paint.erase(child);  // AttachChild ends a PaintHidden.
  Display* dpy = Dpy();
  if (!dpy) return;
  XMapWindow(dpy, W(child));
  XRaiseWindow(dpy, W(child));
  XSync(dpy, False);
}

void DetachChild(WindowHandle parent, WindowHandle child) {
  Display* dpy = Dpy();
  if (dpy) XUnmapWindow(dpy, W(child));
}

void PaintTick() {
  g_paint_ticking = false;
  double now = NowMs();
  Display* dpy = Dpy();
  std::vector<WindowHandle> expired;
  for (const auto& kv : g_paint)
    if (now >= kv.second) expired.push_back(kv.first);
  for (WindowHandle w : expired) {
    if (dpy) {
      XUnmapWindow(dpy, W(w));
      XMoveWindow(dpy, W(w), 0, 0);
    }
    g_paint.erase(w);
  }
  if (!g_paint.empty()) CefPostDelayedTask(TID_UI, base::BindOnce(&PaintTick), 500);
}

void PaintHidden(WindowHandle window, int ms) {
  Display* dpy = Dpy();
  if (!dpy) return;
  // Off the screen but mapped, so the page paints and CDP captures have a frame to copy; a
  // later call extends the deadline, AttachChild ends it.
  g_paint[window] = NowMs() + ms;
  XMoveWindow(dpy, W(window), -10000, -10000);
  XMapWindow(dpy, W(window));
  XLowerWindow(dpy, W(window));
  XSync(dpy, False);
  if (!g_paint_ticking) {
    g_paint_ticking = true;
    CefPostDelayedTask(TID_UI, base::BindOnce(&PaintTick), 500);
  }
}

// Hides or shows a hidden tab's page view (Mac: ReleaseHiddenFrames keeps the focused view).
void HidePage(WindowHandle window, bool hide) {}

// TODO(linux): a layered child holding the decoded JPEG (window previews).
void AddBackdrop(WindowHandle parent, WindowHandle child, const std::string& jpeg) {}
void ClearBackdrop(WindowHandle parent) {}

// No app icon or rounded corners without a desktop theme; the window is remembered for HideApp.
void StyleWindow(WindowHandle window, double corner_radius, bool shadow) { g_windows.push_back(window); }

// TODO(linux): XShape click-through for the hints.
void SetIgnoresMouse(WindowHandle window, bool ignores) {}

bool SameWindow(WindowHandle a, WindowHandle b) { return a && W(a) == W(b); }

// No app menu with key equivalents on Linux: OnKey alone decides there.
double KeyEventTime(const void*) { return 0; }

void PostTestKey(WindowHandle, char, int, int, bool, bool, bool) {}
std::string TestWindowState(WindowHandle) { return "0 0 -"; }
std::string TestLiveObjects(int) { return ""; }

double Uptime() {
  struct timespec ts{};
  clock_gettime(CLOCK_BOOTTIME, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}

bool IsLeftMouseDown() {
  Display* dpy = Dpy();
  if (!dpy) return false;
  Window root = RootWindow(dpy, 0), child = 0;
  int rx = 0, ry = 0, wx = 0, wy = 0;
  unsigned int mask = 0;
  XQueryPointer(dpy, root, &root, &child, &rx, &ry, &wx, &wy, &mask);
  return (mask & Button1Mask) != 0;
}

// Polls the cursor until the button is released (the macOS version runs a local event loop).
void TrackHorizontalDrag(WindowHandle window, std::function<void(int x)> on_move) {
  struct Poll {
    static void Tick(WindowHandle window, std::function<void(int)> cb, int last) {
      if (!IsLeftMouseDown()) return;
      Display* dpy = Dpy();
      if (!dpy) return;
      Window root = RootWindow(dpy, 0), child = 0;
      int rx = 0, ry = 0, wx = 0, wy = 0;
      unsigned int mask = 0;
      XQueryPointer(dpy, root, &root, &child, &rx, &ry, &wx, &wy, &mask);
      if (wx != last) cb(wx);
      CefPostDelayedTask(TID_UI, base::BindOnce(&Tick, window, cb, wx), 16);
    }
  };
  Poll::Tick(window, std::move(on_move), INT_MIN);
}

// TODO(linux): a thin child window with size cursors that reports drags.
void SetSplitDivider(WindowHandle window, int x, int y, int w, int h, bool stacked,
                     std::function<void(int sx, int sy)> on_drag, std::function<void()> reset,
                     std::function<void(int step)> on_key, std::function<void()> on_drag_end) {}

// TODO(linux): the split-pane ‹ › buttons are a native macOS panel; ⌘[ ⌘] still work.
void SetPaneNav(WindowHandle, bool, std::function<void(bool)>) {}

// TODO(linux): no agent frame on Linux yet (macOS draws a capture-hidden ring).
void SetDrivenFrame(WindowHandle, bool) {}

void SetFloating(WindowHandle window, bool floating, const std::string& title) {
  // A titled always-on-top window needs a window manager; Xvfb has none, so a floated tab
  // keeps its frame and raises instead.
  Display* dpy = Dpy();
  if (dpy && floating) {
    XRaiseWindow(dpy, W(window));
    XSync(dpy, False);
  }
}

// shortcut: topmost also floats over other apps; owner-relative ordering if that bothers anyone.
void KeepAbove(WindowHandle window) {
  Display* dpy = Dpy();
  if (!dpy) return;
  XRaiseWindow(dpy, W(window));
  XSync(dpy, False);
}

bool IsFullScreen(WindowHandle window) {
  Display* dpy = Dpy();
  if (!dpy) return false;
  Atom prop = XInternAtom(dpy, "_NET_WM_STATE", False);
  Atom state = XInternAtom(dpy, "_NET_WM_STATE_FULLSCREEN", False);
  Atom type = 0;
  int fmt = 0;
  unsigned long items = 0, after = 0;
  unsigned char* data = nullptr;
  bool full = false;
  if (XGetWindowProperty(dpy, W(window), prop, 0, 32, False, XA_ATOM, &type, &fmt, &items, &after, &data) ==
          Success &&
      data) {
    for (unsigned long i = 0; i < items; ++i)
      if (reinterpret_cast<Atom*>(data)[i] == state) full = true;
    XFree(data);
  }
  return full;
}

void SetFullScreen(WindowHandle window, bool on) {
  Display* dpy = Dpy();
  if (!dpy) return;
  Atom prop = XInternAtom(dpy, "_NET_WM_STATE", False);
  Atom state = XInternAtom(dpy, "_NET_WM_STATE_FULLSCREEN", False);
  XEvent ev{};
  ev.type = ClientMessage;
  ev.xclient.window = W(window);
  ev.xclient.message_type = prop;
  ev.xclient.format = 32;
  ev.xclient.data.l[0] = on ? 1 : 0;  // _NET_WM_STATE_ADD / _NET_WM_STATE_REMOVE.
  ev.xclient.data.l[1] = static_cast<long>(state);
  ev.xclient.data.l[2] = 0;
  XSendEvent(dpy, RootWindow(dpy, 0), False, SubstructureRedirectMask | SubstructureNotifyMask, &ev);
  XSync(dpy, False);
}

// The X11 clipboard: own CLIPBOARD and serve SelectionRequests from a delayed-task poll,
// because CEF's message loop never runs X events and a paste would otherwise find an owner
// that answers nothing. xclip does the same trick with a forked process.
void ClipTick() {
  Display* dpy = Dpy();
  if (!dpy || !g_clip) return;
  Atom clip = XInternAtom(dpy, "CLIPBOARD", False);
  Atom utf8 = XInternAtom(dpy, "UTF8_STRING", False);
  Atom targets = XInternAtom(dpy, "TARGETS", False);
  while (XPending(dpy)) {
    XEvent ev;
    XNextEvent(dpy, &ev);
    if (ev.type == SelectionClear && ev.xselectionclear.selection == clip) {
      g_clip->win = 0;
      return;
    }
    if (ev.type != SelectionRequest || ev.xselectionrequest.owner != g_clip->win) continue;
    XSelectionEvent reply{};
    reply.type = SelectionNotify;
    reply.requestor = ev.xselectionrequest.requestor;
    reply.selection = clip;
    reply.target = ev.xselectionrequest.target;
    reply.time = ev.xselectionrequest.time;
    reply.property = ev.xselectionrequest.property;
    if (ev.xselectionrequest.target == targets) {
      Atom list[2] = {targets, utf8};
      XChangeProperty(dpy, reply.requestor, reply.property, XA_ATOM, 32, PropModeReplace,
                      reinterpret_cast<unsigned char*>(list), 2);
    } else if (ev.xselectionrequest.target == utf8 || ev.xselectionrequest.target == XA_STRING) {
      XChangeProperty(dpy, reply.requestor, reply.property, utf8, 8, PropModeReplace,
                      reinterpret_cast<const unsigned char*>(g_clip->text.data()), g_clip->text.size());
    } else
      reply.property = 0;  // None: the requester retries with what we serve.
    XSendEvent(dpy, reply.requestor, False, 0, reinterpret_cast<XEvent*>(&reply));
  }
  XSync(dpy, False);
  CefPostDelayedTask(TID_UI, base::BindOnce(&ClipTick), 100);
}

void CopyText(const std::string& text) {
  Display* dpy = Dpy();
  if (!dpy) return;
  if (!g_clip) {
    g_clip = new Clip();
    g_clip->win = XCreateSimpleWindow(dpy, RootWindow(dpy, 0), 0, 0, 1, 1, 0, 0, 0);
    CefPostDelayedTask(TID_UI, base::BindOnce(&ClipTick), 100);
  }
  Atom clip = XInternAtom(dpy, "CLIPBOARD", False);
  Atom utf8 = XInternAtom(dpy, "UTF8_STRING", False);
  g_clip->text = text;
  XSetSelectionOwner(dpy, clip, g_clip->win, CurrentTime);
  XChangeProperty(dpy, g_clip->win, utf8, utf8, 8, PropModeReplace,
                  reinterpret_cast<const unsigned char*>(text.data()), text.size());
  XSync(dpy, False);
}

// Four clear-history choices fit a popup menu; the native menu is missing (PopupMenu stub),
// so the caller's done never fires and the sheet stays as-is until a real menu exists.
void ChooseLookback(WindowHandle window, const std::string& what, std::function<void(double since)> done) {
  PopupMenu({"-Clear " + what + " from…", "", "The last hour", "Today", "The last 7 days", "All time"},
            [=](int i) {
              const double back[] = {3600, 86400, 7 * 86400, 0};
              if (i >= 2 && i <= 5) done(back[i - 2] ? NowSeconds() - back[i - 2] : 0);
            });
}

// TODO(linux): scripts/update-cef.sh rebuilds Chromium from a checkout; a stock CEF install
// has nothing to rebuild, so this says so.
void UpdateChromium(WindowHandle window) {
  fprintf(stderr, "Roar: Updating Chromium from a checkout is not available on Linux yet.\n");
}

// No updater on Linux (no Sparkle, no WinSparkle): the releases page is the update channel.
void CheckForUpdates() {
  std::string xdg = Which("xdg-open");
  if (!xdg.empty()) RunTool(xdg, {"https://github.com/roarbrowser/roar/releases"}, nullptr, nullptr);
}

void SendDiagnostics() {
  // The zip a Mac or Windows build attaches: logs with home paths and URLs removed, opened
  // in the file manager next to a mailto draft that asks for it.
  std::error_code ec;
  fs::path dir = fs::temp_directory_path() / "Roar Diagnostics", zip = fs::temp_directory_path() / "Roar Diagnostics.zip";
  fs::remove_all(dir, ec);
  fs::remove(zip, ec);
  fs::create_directories(dir, ec);
  std::string home = HomeDir();
  std::regex url(R"((https?|wss?|file)://\S+)");
  auto put = [&](const char* name, std::string text) {
    for (size_t i; !home.empty() && (i = text.find(home)) != std::string::npos;) text.replace(i, home.size(), "~");
    std::ofstream(dir / name, std::ios::binary) << std::regex_replace(text, url, "<url>");
  };
  auto read = [](const fs::path& p) {
    std::ifstream in(p, std::ios::binary);
    std::stringstream ss;
    ss << in.rdbuf();
    return ss.str();
  };
  put("info.txt", "Roar " ROAR_VERSION "\nLinux\n");
  fs::path data = fs::u8path(State::Get().Dir());
  put("roar.log.old", read(data / "roar.log.old"));
  put("roar.log", read(data / "roar.log"));
  std::string sh = Which("sh");
  if (!sh.empty()) RunTool(sh, {"-c", "cd " + Quote(dir.string()) + " && zip -qr " + Quote(zip.string()) + " ."}, nullptr, nullptr);
  RevealInFinder(fs::exists(zip, ec) ? zip.string() : dir.string());
  std::string xdg = Which("xdg-open");
  if (!xdg.empty())
    RunTool(xdg, {"mailto:roarbrowser@gmail.com?subject=" + CefURIEncode("Roar " ROAR_VERSION " diagnostics", false).ToString()},
            nullptr, nullptr);
}

// No Sparkle build number on Linux (no in-app updates yet).
std::string BundleBuild() { return ""; }

// The freedesktop Trash, so a deleted file can be restored.
bool MoveToTrash(const std::string& path) {
  std::error_code ec;
  fs::path p(path), home(HomeDir());
  fs::path files = home / ".local/share/Trash/files", info = home / ".local/share/Trash/info";
  fs::create_directories(files, ec), fs::create_directories(info, ec);
  fs::path dest = files / p.filename();
  for (int i = 1; fs::exists(dest, ec); ++i)
    dest = files / (p.stem().string() + " (" + std::to_string(i) + ")" + p.extension().string());
  fs::rename(p, dest, ec);
  if (ec) {  // A cross-device move: copy, then remove the original.
    fs::copy(p, dest, fs::copy_options::recursive | fs::copy_options::skip_existing, ec);
    if (ec) return false;
    fs::remove_all(p, ec);
  }
  char stamp[32];
  time_t now = time(nullptr);
  struct tm tm{};
  localtime_r(&now, &tm);
  strftime(stamp, sizeof stamp, "%Y-%m-%dT%H:%M:%S", &tm);
  std::ofstream(info / (dest.filename().string() + ".trashinfo"))
      << "[Trash Info]\nPath=" << p.string() << "\nDeletionDate=" << stamp << "\n";
  return true;
}

// No updater runs on Linux, so the Settings switches stay off and setting them does nothing.
bool UpdaterRunning() { return false; }
bool AutoUpdateChecks() { return false; }
bool AutoUpdateDownloads() { return false; }
void SetAutoUpdate(bool checks, bool downloads) {}

std::string UniqueDownloadPath(const std::string& name) {
  fs::path dir = fs::path(HomeDir()) / "Downloads";
  fs::path p = dir / name;
  std::error_code ec;
  fs::path stem = p.stem(), ext = p.extension();
  for (int i = 1; fs::exists(p, ec) || fs::exists(p.string() + ".crdownload", ec); ++i)
    p = dir / (stem.string() + " (" + std::to_string(i) + ")" + ext.string());
  return p.string();
}

int RenameNoReplace(const std::string& from, const std::string& to) {
  if (link(from.c_str(), to.c_str()) == 0) {  // No replace: EEXIST when |to| exists.
    unlink(from.c_str());
    return 0;
  }
  return errno == EEXIST ? 1 : -1;
}

// TODO(linux): a native popup menu needs GTK or a hand-drawn one; the four clear-history
// choices and the context menu wait for it. dismissed: done is never called.
void PopupMenu(const std::vector<std::string>& titles, std::function<void(int index)> done) {}

// No message box without GTK; downloads are allowed without asking (a headless service
// has nobody to ask), which is also what the Mac sheet's default button does.
void ConfirmDownload(WindowHandle window, const std::string& name, const std::string& host,
                     std::function<void(bool allow)> done) {
  if (done) done(true);
}

// No quarantine attribute on Linux; Chromium's own download metadata is the whole story.
void QuarantineDownload(const std::string& path, const std::string& url) {}

void RevealInFinder(const std::string& path) {
  std::string xdg = Which("xdg-open");
  if (xdg.empty()) return;
  std::error_code ec;
  fs::path p(path);
  RunTool(xdg, {fs::is_directory(p, ec) ? p.string() : p.parent_path().string()}, nullptr, nullptr);
}

// macOS Full Disk Access (for the Safari import) has no Linux counterpart.
void OpenFullDiskAccessSettings() {}

bool OpenInApp(WindowHandle window, const std::string& url) {
  size_t colon = url.find(':');
  if (colon == std::string::npos) return false;
  std::string mime = "x-scheme-handler/" + url.substr(0, colon);
  std::string xdg = Which("xdg-mime");
  if (xdg.empty()) return false;
  std::string out;
  RunTool(xdg, {"query", "default", mime}, &out, nullptr);
  for (char& c : out)
    if (c == '\n' || c == '\r') c = ' ';
  while (!out.empty() && out.back() == ' ') out.pop_back();
  if (out.empty() || out == "default") return false;  // No app handles the scheme.
  std::string open = Which("xdg-open");
  if (!open.empty()) RunTool(open, {url}, nullptr, nullptr);
  return true;
}

std::string SaveMarkdown(const std::string& title, const std::string& markdown) {
  std::string name = title.empty() ? "page" : title;
  for (char& c : name)
    if (strchr("/\\:*?\"<>|\n\r\t", c)) c = ' ';
  while (!name.empty() && name.back() == ' ') name.pop_back();
  while (!name.empty() && name.front() == ' ') name.erase(0, 1);
  if (name.size() > 80) name.resize(80);
  fs::path p = UniqueDownloadPath(name + ".md");
  std::ofstream f(p, std::ios::binary);
  if (!(f << markdown)) return "";
  return p.string();
}

// Model chat API keys: one JSON file in the data dir (0600), the Linux counterpart of the
// macOS login Keychain and the Windows Credential Manager entry.
std::string SecretFile() { return State::Get().Dir() + "/model-secrets.json"; }

std::map<std::string, std::string> ReadSecrets() {
  std::map<std::string, std::string> out;
  CefRefPtr<CefValue> json = CefParseJSON(ReadResource(SecretFile()), JSON_PARSER_RFC);
  auto dict = json ? json->GetDictionary() : nullptr;
  if (!dict) return out;
  CefDictionaryValue::KeyList keys;
  if (!dict->GetKeys(keys)) return out;
  for (const auto& key : keys) out[key.ToString()] = dict->GetString(key).ToString();
  return out;
}

std::string SecretGet(const std::string& account) {
  auto all = ReadSecrets();
  auto it = all.find(account);
  return it == all.end() ? "" : it->second;
}

bool SecretSet(const std::string& account, const std::string& value) {
  auto all = ReadSecrets();
  if (value.empty()) all.erase(account);
  else all[account] = value;
  auto json = CefValue::Create();
  auto dict = json->GetDictionary();
  for (const auto& kv : all) dict->SetString(kv.first, kv.second);
  return AtomicWrite(SecretFile(), CefWriteJSON(json, JSON_WRITER_DEFAULT).ToString());
}

bool SecretHas(const std::string& account) { return ReadSecrets().count(account) > 0; }

void SearchGitHub(const std::string& query, std::function<void(std::string json, std::string error)> done) {
  std::string gh = Which("gh");
  if (gh.empty()) return done("", "Install the GitHub CLI (gh) to see pull requests here.");
  std::thread([=] {
    std::string out, err;
    int status = RunTool(gh, {"api", "-X", "GET", "search/issues", "-f", "q=" + query, "-f", "per_page=25"}, &out, &err);
    std::string error;
    if (status != 0)
      error = err.find("auth login") != std::string::npos || err.find("not logged") != std::string::npos
                  ? "Run `gh auth login` to connect GitHub."
                  : "GitHub search failed: " + err;
    OnUi(base::BindOnce([](std::function<void(std::string, std::string)> cb, std::string j, std::string e) { cb(j, e); },
                        done, status == 0 ? out : "", error));
  }).detach();
}

void GitHubContributions(std::function<void(std::string json)> done) {
  const char* mock = getenv("ROAR_GARDEN_MOCK");
  std::string gh = Which("gh"), curl = Which("curl");
  if ((!mock && gh.empty()) || curl.empty()) return done("");
  std::string host = mock ? mock : "https://github.com";
  std::thread([=] {
    std::string login = "mock", json;
    if (!mock) {
      login.clear();
      if (RunTool(gh, {"api", "user", "--jq", ".login"}, &login, nullptr) != 0) login.clear();
      while (!login.empty() && isspace(static_cast<unsigned char>(login.back()))) login.pop_back();
    }
    std::string html;
    if (roar::GardenLoginOk(login) &&
        RunTool(curl, {"-sfL", "--max-filesize", "4194304", host + "/users/" + login + "/contributions"}, &html, nullptr) == 0)
      json = roar::GardenJson(html, login);
    OnUi(base::BindOnce([](std::function<void(std::string)> cb, std::string j) { cb(j); }, done, json));
  }).detach();
}

void GitHubAuthStatus(std::function<void(std::string status)> done) {
  std::string gh = Which("gh");
  if (gh.empty()) return done("missing");
  std::thread([=] {
    int status = RunTool(gh, {"auth", "status", "--hostname", "github.com"}, nullptr, nullptr);
    OnUi(base::BindOnce([](std::function<void(std::string)> cb, std::string r) { cb(r); }, done,
                        std::string(status == 0 ? "ok" : "signed-out")));
  }).detach();
}

std::string HomeDir() {
  const char* h = getenv("HOME");
  if (h && *h) return h;
  const passwd* pw = getpwuid(getuid());
  return pw && pw->pw_dir ? pw->pw_dir : "";
}

void ClaudeMcpAdd(const std::string& server, std::function<void(bool ok)> done) {
  std::string claude = Which("claude");
  for (const std::string& p : {HomeDir() + "/.local/bin/claude", HomeDir() + "/.claude/local/claude"})
    if (claude.empty() && access(p.c_str(), X_OK) == 0) claude = p;
  if (claude.empty()) return done(false);
  std::thread([=] {
    RunTool(claude, {"mcp", "remove", "--scope", "user", "roar"}, nullptr, nullptr);
    int status = RunTool(claude, {"mcp", "add", "--scope", "user", "roar", "--", server}, nullptr, nullptr);
    OnUi(base::BindOnce([](std::function<void(bool)> cb, bool ok) { cb(ok); }, done, status == 0));
  }).detach();
}

// TODO(linux): a folder chooser needs GTK; the agent-start flow has no button yet.
void ChooseFolder(std::function<void(const std::string& path)> done) { done(""); }

// The bundled roar-mcp: scripts/build-linux.sh installs a `roar-mcp` wrapper (node over
// mcp/roar-mcp.mjs) beside the executable, which is what runs here.
void RoarMcp(std::vector<std::string> args, std::function<void(const std::string& out)> done) {
  std::string exe = ResourcePath("roar-mcp");
  std::thread([=] {
    std::string out;
    RunTool(exe, args, &out, nullptr);
    OnUi(base::BindOnce([](std::function<void(const std::string&)> cb, std::string o) { cb(o); }, done, out));
  }).detach();
}

// Runs |exe| with |args| in |cwd| and its own process group, with Roar's own environment
// except PATH = |path|: stdout streams to on_out, the exit ends with on_exit(status, stderr
// tail), both on the UI thread. status: the exit code, -1 when it couldn't start, -2 when it
// ran past |timeout_s| and was killed. Returns the pid, 0 on failure.
struct Stream {
  pid_t pid = 0;
};
std::map<int, Stream*> g_streams;

// Stateless trampolines for base::BindOnce (it takes no capturing lambdas): the UI-thread
// callbacks SpawnStream's reader threads fire.
void RunOut(const std::function<void(const std::string&)>& cb, std::string chunk) { cb(chunk); }
void RunExit(const std::function<void(int, const std::string&)>& cb, int code, std::string err) {
  cb(code, err);
}

int SpawnStream(const std::string& exe, const std::vector<std::string>& args, const std::string& cwd,
                const std::string& path, const std::string& input, int timeout_s,
                std::function<void(const std::string& chunk)> on_out,
                std::function<void(int status, const std::string& err)> on_exit) {
  int out_fd[2], err_fd[2], in_fd[2];
  if (pipe(out_fd) || pipe(err_fd) || pipe(in_fd)) return 0;
  pid_t pid = fork();
  if (pid < 0) return 0;
  if (pid == 0) {
    setsid();
    if (!cwd.empty() && chdir(cwd.c_str()) != 0) _exit(127);
    dup2(in_fd[0], 0), dup2(out_fd[1], 1), dup2(err_fd[1], 2);
    close(out_fd[0]), close(out_fd[1]), close(err_fd[0]), close(err_fd[1]), close(in_fd[0]), close(in_fd[1]);
    if (!path.empty()) setenv("PATH", path.c_str(), 1);
    std::vector<char*> argv;
    argv.push_back(const_cast<char*>(exe.c_str()));
    for (const auto& a : args) argv.push_back(const_cast<char*>(a.c_str()));
    argv.push_back(nullptr);
    execvp(exe.c_str(), argv.data());
    _exit(127);
  }
  close(in_fd[0]), close(out_fd[1]), close(err_fd[1]);
  if (!input.empty()) {
    ssize_t wrote = write(in_fd[1], input.data(), input.size());
    (void)wrote;
  }
  close(in_fd[1]);
  auto* stream = new Stream();
  stream->pid = pid;
  g_streams[pid] = stream;
  auto kill_late = [stream, timeout_s] {
    if (timeout_s > 0) {
      std::this_thread::sleep_for(std::chrono::seconds(timeout_s));
      if (g_streams.count(stream->pid)) kill(-stream->pid, SIGKILL);  // -2 below: the reaper sees the signal.
    }
  };
  std::thread(kill_late).detach();
  std::thread([=] {
    char buf[4096];
    ssize_t n;
    while ((n = read(out_fd[0], buf, sizeof buf)) > 0) {
      std::string chunk(buf, n);
      OnUi(base::BindOnce(&RunOut, on_out, chunk));
    }
    close(out_fd[0]);
  }).detach();
  std::thread([=] {
    std::string err;
    char buf[4096];
    ssize_t n;
    while ((n = read(err_fd[0], buf, sizeof buf)) > 0) {
      err.append(buf, n);
      if (err.size() > 8192) err.erase(0, err.size() - 4096);  // Keep the tail only.
    }
    close(err_fd[0]);
    int status = 0;
    bool signaled = false;
    waitpid(pid, &status, 0);
    if (WIFSIGNALED(status)) signaled = true;
    int code = signaled ? -2 : (WIFEXITED(status) ? WEXITSTATUS(status) : -1);
    auto it = g_streams.find(pid);
    if (it != g_streams.end()) {
      delete it->second;
      g_streams.erase(it);
    }
    OnUi(base::BindOnce(&RunExit, on_exit, code, err));
  }).detach();
  return pid;
}

void KillStream(int pid) {
  auto it = g_streams.find(pid);
  if (it != g_streams.end()) kill(-pid, SIGTERM);
}

}  // namespace roar::platform