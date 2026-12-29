// Owns the Roar windows, the tabs and every user-facing command.
//
// CEF ties a Chrome-style window to the first Chrome-style BrowserView it ever
// hosts, so one window cannot switch between tabs. Roar therefore uses:
//   - a frameless Alloy-style shell window holding the sidebar;
//   - one frameless Chrome-style window per tab, attached as a macOS child
//     window over the shell's content area (only the active one is shown);
//   - small Alloy-style child windows for the command bar and the hint toast.
// Chrome style on the tabs keeps extensions, DevTools and CDP behaving like
// Chrome.
#pragma once

#include "key_passthrough.h"
#include "agent_mark.h"
#include "start_tab.h"
#include "agent_queue.h"
#include "dictation.h"
#include "notify_prefs.h"
#include "hermes_server.h"
#include "hermit_server.h"
#include "platform.h"
#include "state.h"
#include <memory>
#include <functional>
#include <deque>
#include <filesystem>
#include <map>
#include <set>
#include <string>
#include <vector>

#include "include/cef_browser.h"
#include "include/cef_context_menu_handler.h"
#include "include/cef_download_handler.h"
#include "include/cef_request_context.h"
#include "include/views/cef_box_layout.h"
#include "include/views/cef_browser_view.h"
#include "include/views/cef_panel.h"
#include "include/views/cef_window.h"
#include "include/wrapper/cef_message_router.h"
#include "include/cef_urlrequest.h"

namespace roar {

class Client;

std::string Version();  // controller_backup.cc: "1.36.0".

struct Tab {
  int id = 0;
  CefRefPtr<CefBrowserView> view;
  CefRefPtr<CefWindow> window;  // Created on first activation.
  bool floating = false;        // Detached into an always-on-top mini window.
  std::string url;
  std::string title;
  std::string name;  // Given in Roar (agent.rename); shown instead of title when set.
  std::string favicon;
  std::string icon;  // Custom icon for a pinned tab: an emoji or an image URL.
  bool pinned = false;
  std::string home_url;  // A pinned tab's pinned address: saved, and Cmd-W returns to it.
  bool loading = false;
  bool can_back = false;
  bool can_forward = false;
  double last_active = 0;
  int space = 0;
  int win = 0;  // The Win (shell window) that owns it; kept tabs list in every window's sidebar.
  std::string folder;  // "mail" or "github": the space's one tab for that sidebar group's links.
  std::string folder_item;  // The folder link it opened; the sidebar shows the tab in its place.
  int group = 0;
  int opener = 0;  // The tab whose link opened this one; not saved.
  // Ghost tab: an in-memory profile shared by all ghost tabs, never saved,
  // archived or recorded in history. Shown in every space.
  bool ghost = false;
  bool driven = false;   // An outside CDP client (an agent) is attached to its page.
  AgentMark agent;       // Saved: an agent opened or acted on it (agent_mark.h).
  bool restored_first_load = false;  // Reopened at launch: its first load is not the person using Roar (badge days).
  bool agent_active = false;  // AgentActive, refreshed by PollDriven.
  std::string ask_llm;  // The AI site an Ask opened it for ("Claude"): listed under AI; saved with the tab.
  std::string mcp_owner;  // The roar-mcp connection that opened it (agent.space claim); not saved.
  bool for_person = false;  // An agent opened it for the person (new_page background: false): it stays when they let go; not saved.
  bool audible = false;  // A media element is playing sound (MediaWatcher in controller.cc).
  double hidden_at = 0;  // When its window last went off screen; 0 while shown or without a window (UnloadHiddenTabs).
  bool frame_released = false;  // Its page's view is hidden and its last frame given back (ReleaseHiddenFrames).
  bool unloaded = false;  // Roar unloaded it while hidden (UnloadTab): no page until it is shown again.
  bool muted = false;
  std::string reader_origin;  // The article's address while the tab shows Reader mode.
  std::string reader_markdown;
  std::string reader_title;
};

// One shell window: its sidebar and the tab it shows. Each window has its own active tab and
// space; spaces' profiles (CefRequestContext) are shared, so cookies are live across windows.
// The command bar, find bar, hint and extension popup are single and follow the focused window.
struct Win {
  int id = 0;
  CefRefPtr<CefWindow> shell;
  CefRefPtr<CefBoxLayout> layout;
  CefRefPtr<CefPanel> sidebar_panel;
  CefRefPtr<CefView> sidebar_button;  // Windows only: shows a collapsed sidebar.
  CefRefPtr<CefBrowserView> sidebar;
  int active_id = 0;
  int space = 0;  // Its active space while another window is focused (State::active_space is the focused one's).
  bool sidebar_visible = true;
  bool fill_hid_sidebar = false;  // Full screen step one hid the sidebar; leaving full screen shows it again.
  bool closing = false;  // Its shell is closing: its tabs go without picking a successor.
};

// One file saved from a page, listed on roar://ui/downloads.html.
struct Download {
  int id = 0;
  int item_id = 0;  // CEF's id, only unique within one profile.
  std::string name;
  std::string path;
  std::string url;
  std::string title;  // The page it came from, for auto-name downloads; empty for ghost tabs.
  int64_t received = 0;
  int64_t total = 0;  // -1 when the server didn't say.
  int64_t speed = 0;
  bool done = false;
  bool canceled = false;
  bool failed = false;
  bool ghost = false;  // From a ghost tab: dropped from the list when the session ends.
  CefRefPtr<CefDownloadItemCallback> control;  // Set while in progress.
};

class Controller {
 public:
  using Callback = CefMessageRouterBrowserSide::Callback;

  static Controller* Get();
  CefRefPtr<CefClient> client();

  void Start();
  void Focus();
  // ⌘N: another shell window in this process, in the focused window's space.
  void NewWindow();
  void OnShellActivated(CefRefPtr<CefWindow> shell);
  void OnShellResized(CefRefPtr<CefWindow> shell);
  size_t window_count() const { return wins_.size(); }
  // Roar went to the background: paint the visible tabs onto the shell window,
  // so window previews that capture only it (Vorssaint) show the page.
  void PaintPreview();
  void ClearPreview();
  // Roar came to the front: a tab shown meanwhile gets the key window it could not take then.
  void OnAppActive();
  void OnPreviewShot(int tab_id, const std::string& jpeg);
  void Quit();
  // Sparkle's install-and-relaunch: unpinned tabs that a relaunch would drop, and saving the
  // session with an update-restore marker for `build` so the next launch reopens them.
  int UpdateRestoreCount() const;
  void PrepareUpdateRestore(const std::string& build);

  // Tabs. Ids are stable for the life of the process.
  // space < 0 means the active space.
  int NewTab(const std::string& url, bool activate, bool pinned = false, double last_active = 0,
             int space = -1, bool ghost = false, int opener = 0);
  // A link or file from another app: a new, active tab in the space its Settings > Spaces rule names (space_rules.h).
  // One that comes before Start (it launched Roar) waits for it.
  void OpenLink(const std::string& url);
  // Opens a CDP Target.createTarget page as a tab; returns its browser id, or 0.
  int OpenTargetTab(const std::string& url);
  int last_target_tab_ = 0;
  std::map<std::string, std::set<int>> driving_;  // Agent name -> tabs roar-mcp says it acts on (agent.drive).  // The tab CDP createTarget opened last (agent.front).
  // Whether remote CDP clients may see this browser (Roar's DevTools filter).
  bool AgentMayReach(int browser_id, const std::string& profile_path, bool off_the_record);
  bool AgentMayReachWorker(const std::string& url, const std::string& profile_path, bool off_the_record);
  std::set<std::string> GhostReachExtensions(int space);
  bool GhostReachGuarded(int space, const std::string& url);
  int GhostSourceSpace();
  // Desktop apps registered with Chrome only (controller_native.cc).
  void WatchExtensions(int space);
  void NativeHostsSoon();
  void NativeHostsIfChanged();
  void SyncNativeHosts();
  std::string NativeAppsJson();
  bool SetNativeAllowed(const std::string& id, bool on);
  bool NativeReachGuarded(const std::string& url);
  bool ExtensionsPageNavigation(CefRefPtr<CefBrowser> browser, const std::string& url);
  CefRefPtr<CefRequestContext> SpaceContext(int space);
  // Site tweaks across spaces: tells a worker whether sharing is on and, when it is, passes its snapshot to the others.
  void TweaksShareFrom(const std::string& session);
  // Where a connection's pages open by default: the active space, else the first
  // that allows agents; -1 when none does. Never shared between connections.
  int AgentSpace();
  // A link opened in a new tab: beside its opener, in the opener's space and group.
  int NewTabFrom(CefRefPtr<CefBrowser> opener, const std::string& url, bool activate);
  int SpaceOfProfile(CefRefPtr<CefBrowser> browser);  // -1 when its profile matches no space.
  bool AdoptPopup(CefRefPtr<CefBrowser> opener, CefRefPtr<CefBrowserView> popup);
  void ReloadBrowser(CefRefPtr<CefBrowser> browser, bool ignore_cache);
  void ActivateTab(int id);
  CefRefPtr<CefRequestContext> ContextFor(int space);
  // How CloseTab treats the tab. kArchive: a close by the person, a page or their script, kept in Recently Closed
  // (ghost tabs and Roar's own pages never are). kDrop: never the person's to restore (the start page, an agent's
  // page it closed or its task let go). kMove: the page reopens in another space, so it is not a close.
  enum class Close { kArchive, kDrop, kMove };
  void CloseTab(int id, Close how = Close::kArchive);
  void Navigate(int id, const std::string& url);
  void SetPinned(int id, bool pinned);
  void SetGroup(int id, int group);
  // Pinned tabs and tabs in pinned groups: restored on launch, kept by ⌘W.
  bool IsKept(const Tab& tab);
  void DropGroupIfEmpty(int group, bool closed = false);  // closed: its last tab was just closed.
  void CloseActiveUnlessKept();
  bool ExecuteScript(int id, const std::string& code);
  // AppleScript `execute javascript`: refuses Roar pages, ghost tabs and spaces with agents off.
  bool ExecuteScriptFromApp(int id, const std::string& code);
  const std::vector<Tab>& tabs() const { return tabs_; }
  int active_id() const { return win_->active_id; }

  // Commands.
  void ShowCommandBar(bool new_tab, bool ghost = false);
  void HideCommandBar();
  void CleanTabs();
  void ClearArchive();
  void RestoreArchived(size_t index);
  // |target| is "copy", "save", or an LLM id from kLlms to open the page in.
  void ExtractActive(const std::string& target, int tab_id = 0, const std::string& prompt = "");
  // The tab's best video (0: the active tab), in any frame, even where the site turned it off (pip_runner.h).
  void PictureInPicture(int tab_id = 0);
  void OnPipResult(int tab_id, const std::string& result);
  // The person switched tabs (sidebar, ⌃Tab, ⌘1-9): shows |id|, then puts the tab they left in picture in picture
  // when it plays a video with sound (settings.auto_pip). Agents, Roar's own switches and closing a tab use
  // ActivateTab, which only closes the picture in picture this opened for the tab coming back.
  void ActivateTabByPerson(int id);
  void FloatActiveTab();
  void SetFaviconData(int tab_id, const std::string& url, const std::string& data);
  void DockTab(int id);
  void Back();
  void Forward();
  void Reload(bool ignore_cache = false);
  void OpenSettings();
  void ToggleSidebar();
  // 🌐F (View > Enter Full Screen), ⌃⌘F: the first press hides the sidebar so the tab fills the window, the
  // second goes native full screen, the third leaves it (and shows a sidebar the first press hid).
  void FullScreenStep();
  int FullScreenStage();  // 0 normal, 1 the tab fills the window, 2 native full screen.
  bool ShellFullScreen();
  void OnShellFullscreen(CefRefPtr<CefWindow> shell);
  // `attempt` counts retries after a network failure (launch can beat the network).
  void RefreshGitHub(int attempt = 0);
  void RefreshGmail();
  void RefreshGmail(int space, int attempt = 0);
  void HermesResult(int generation, int kind, int code, const std::string& body);  // controller_hermes.cc
  void HermesNext();
  void HermitResult(int generation, int kind, int code, const std::string& body);  // controller_hermit.cc
  void HermitEvent(int generation, const std::string& data);  // One event off the stream; "" when only bytes came.
  void HermitStreamEnd(int generation, int code);
  void RefreshOutlook(int space);
  void FetchOutlookMail(int space, const std::string& host);
  void ImportBrowser(const std::string& browser);
  void ImportArc();
  std::string LibraryJson();
  void SaveToLibrary(bool read_later);
  void OpenUiPage(const std::string& url);
  void OnSpaceReady(int space);
  void CheckFill(int space, bool again = false);
  void OnFillCount(int space, int passwords, int forms);
  void OpenFillPage(int space, bool forms);
  std::map<int, std::pair<int, int>> fill_left_;  // Space: saved passwords, saved addresses and cards.
  // |space| -1: the active one. |bundled|: with uBOL and Site tweaks, which every space already has.
  std::string ExtensionsJson(int space = -1, bool bundled = true);
  std::string GhostExtensionsJson();
  std::string ExtensionSpacesJson();  // Every space with its own extensions, for Settings > Extensions.
  void ReportExtensionCopies();  // A card for what the last launch copied (ext_copy.h).
  void PushActions(const std::string& json);
  // |inspect|: DevTools on the popup, which then stays open while DevTools has focus (closed by a click in Roar).
  void ShowExtensionPopup(const std::string& url, int x, int y, bool inspect = false);
  bool ExtensionPopupInspecting() const { return ext_popup_ && ext_popup_inspect_; }
  bool SplitInGhost(int space, const std::string& id);
  void CloseExtensionPopup();
  void OnExtensionPopupDestroyed(CefRefPtr<CefWindow> window);
  bool IsExtensionPopup(CefRefPtr<CefBrowser> browser);
  bool OnExtensionPopupResize(CefRefPtr<CefBrowser> browser, const CefSize& size);
  void PushSidebar();
  void PushSidebarNow();
  void ShowHint(const std::string& text);
  // Dictation (controller_dictation.cc): every entry point checks DictationAllowed first.
  void DictationToggle();
  void DictationLoad();
  void DictationOff();
  void DictationRemoveModel();
  void OnDictationLine(int generation, const std::string& line);
  CefRefPtr<CefDictionaryValue> DictationJson();
  // Offers to hand a non-web URL to the app that handles its scheme.
  void OpenExternal(const std::string& url);
  void RunCommand(const std::string& id);

  // Spaces: named sets of tabs, each with its own profile.
  void SwitchSpace(int id);
  void CycleSpace(int step);
  int AddSpace(const std::string& name, bool switch_to = true);
  void RenameSpace(int id, const std::string& name);
  void RemoveSpace(int id);

  // Split view: two tabs side by side in the shell.
  void ToggleSplit();

  // Find in page, zoom, print, Reader mode, audio, downloads, history.
  void ShowFind();
  void HideFind(bool refocus = true);
  void FindNext(bool forward);
  void OnFindResult(CefRefPtr<CefBrowser> browser, int identifier, int count, int active);
  void ZoomStep(int direction);  // +1, -1, or 0 for actual size.
  void ApplyZoom(CefRefPtr<CefBrowser> browser, const std::string& url);
  void Print();
  void ToggleReader();
  void ToggleMute(int id);
  void OnAudible(CefRefPtr<CefBrowser> browser, bool audible);
  void CycleTabs(int step);
  bool OnBeforeDownload(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDownloadItem> item,
                        const std::string& suggested_name,
                        CefRefPtr<CefBeforeDownloadCallback> callback);
  void OnDownloadUpdated(CefRefPtr<CefDownloadItem> item,
                         CefRefPtr<CefDownloadItemCallback> callback);
  std::string DownloadsJson();
  std::string HistoryJson(const std::string& query, size_t limit = 500);
  void BuildContextMenu(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefRefPtr<CefContextMenuParams> params,
                        CefRefPtr<CefMenuModel> model);
  bool OnContextMenuCommand(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefRefPtr<CefContextMenuParams> params,
                            int command_id);
  void OpenInSplit(const std::string& url);
  // Two links side by side (link_pair.h). |kind|, |a| and |b| are what a frame's script sent.
  void OnLinkPair(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, const std::string& kind, const std::string& a, const std::string& b);
  void LinkPairLeft(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame);  // |frame| has a new document, or is gone.
  void OpenLinkPair(CefRefPtr<CefBrowser> from, const std::string& first, const std::string& second);
  void HoldTestMenu(CefRefPtr<CefMenuModel> model, CefRefPtr<CefRunContextMenuCallback> callback);
  std::string TestMenu(const std::string& pick);

  // Client and window callbacks.
  void OnBrowserCreated(CefRefPtr<CefBrowser> browser);
  void OnBrowserClosed(CefRefPtr<CefBrowser> browser);
  void OnTitle(CefRefPtr<CefBrowser> browser, const std::string& title);
  void OnAddress(CefRefPtr<CefBrowser> browser, const std::string& url);
  void AdoptStray(CefRefPtr<CefBrowser> browser, const std::string& url);
  void OnFavicon(CefRefPtr<CefBrowser> browser, const std::string& url);
  void OnLoading(CefRefPtr<CefBrowser> browser, bool loading, bool can_back, bool can_forward);
  void OnPageStart(CefRefPtr<CefBrowser> browser);  // A new main-frame document has committed.
  // A real left click at CSS-pixel (x, y) in a Gmail tab, for mail-act.js.
  void OnMailClick(CefRefPtr<CefBrowser> browser, double x, double y);
  // What mail-act.js did (or why it did nothing), shown as a hint.
  void OnMailResult(CefRefPtr<CefBrowser> browser, const std::string& text);
  void OnOutlookMail(CefRefPtr<CefBrowser> browser, const std::string& json);
  // otp-fill.js in a tab: "<nonce> ask" (a code field got focus) or "<nonce> pick" (its suggestion was clicked).
  void OnOtp(CefRefPtr<CefBrowser> browser, const std::string& line);
  // Hidden per-account Gmail pages (MailPageClient): created, finished loading, closed.
  void OnMailPageCreated(const std::string& key, CefRefPtr<CefBrowser> browser);
  void OnMailPageLoaded(CefRefPtr<CefBrowser> browser);
  void OnMailPageClosed(CefRefPtr<CefBrowser> browser);
  void OnDraggableRegions(CefRefPtr<CefBrowser> browser,
                          const std::vector<CefDraggableRegion>& regions);
  // |os_time|: the native event's timestamp (platform::KeyEventTime), 0 when it has none.
  bool OnKey(CefRefPtr<CefBrowser> browser, const CefKeyEvent& event, double os_time = 0);
  // A menu key equivalent (⌘Q, ⌘H, ⌘M) typed in |window|: true when a page there takes it (key_passthrough.h),
  // so the menu item must not act. Hands the key to the page unless OnKey already let this event through.
  bool OnMenuKey(platform::WindowHandle window, int key, int native_key, double time);
  bool OnGesture(CefRefPtr<CefBrowserView> view, cef_gesture_command_t command);
  void CancelChat(int browser_id, int64_t query_id);
  bool HandleQuery(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int64_t query_id,
                   const std::string& request, CefRefPtr<Callback> callback);
  // Settings > Backup's backup.* commands (controller_backup.cc).
  bool HandleBackup(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDictionaryValue> msg, CefRefPtr<Callback> callback);
  // Boards' board.* commands (controller_boards.cc).
  bool HandleBoards(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDictionaryValue> msg, CefRefPtr<Callback> callback);
  bool HandleShare(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDictionaryValue> msg, CefRefPtr<Callback> callback);
  bool CanCloseShell(CefRefPtr<CefWindow> shell);
  void OnShellDestroyed(CefRefPtr<CefWindow> shell);
  bool CanCloseTabWindow(CefRefPtr<CefWindow> window);
  void OnTabWindowCreated(CefRefPtr<CefWindow> window);
  void OnTabWindowActivated(CefRefPtr<CefWindow> window);
  void OnTabWindowMoved(CefRefPtr<CefWindow> window, const CefRect& bounds);
  void SnapTabWindow(int id);
  // Fails closed: a browser Roar can't place in the global or a space
  // profile (a ghost tab's popup, say) counts as ghost.
  bool IsGhostBrowser(CefRefPtr<CefBrowser> browser);
  void ReloadSpace(int space);
  // Forget this site: host's registrable domain and every subdomain, in one space (never the ghost session).
  void ForgetSiteMenu(const std::string& host);
  void ForgetSite(int space, const std::string& host, bool history, bool data);
  void ClearSiteStorage(int space, std::set<std::string> hosts, int tries = 0, int temp_tab = 0);
  void Relayout();
  void ApplySidebarWidth();
  void PollDriven();
  void PollSidebarDragEnd();
  // Hidden tabs past Settings > Unload hidden tabs after lose their page (controller.cc).
  void UnloadHiddenTabs();
  void ReleaseHiddenFrames();
  void RestoreFrame(Tab* tab);
  void UnloadTab(int id);
  double UnloadHiddenSeconds();
  bool MayUnload(const Tab& t, double now, double after);

 private:
  Controller() = default;

  Tab* FindTab(int id);
  Tab* FindTabByBrowser(CefRefPtr<CefBrowser> browser);
  Tab* FindTabByWindow(CefRefPtr<CefWindow> window);
  Tab* ActiveTab() { return FindTab(win_->active_id); }
  // Windows. win_ is the focused one; every per-window member (shell, sidebar, active tab) is read
  // through it, so code that acts for another window switches win_ with a WinScope.
  Win* FindWin(int id);
  Win* WinOfShell(CefRefPtr<CefWindow> shell);
  Win* WinOfSidebar(CefRefPtr<CefBrowser> browser);
  Win* WinOf(const Tab& tab);  // Its owner, or the focused window when that's gone.
  void UseWin(Win* w);  // Makes |w| the focused window (swaps State::active_space).
  void Focused(Win* w);  // UseWin, and records |w| as the window the person is in.
  // Acts as |w| for its lifetime, then returns to the window before, or to the one the person
  // focused meanwhile. A null |w| does nothing.
  struct WinScope {
    WinScope(Controller* c, Win* w) : c(c), prev(c->win_->id), focus(c->focused_win_), set(w) { if (w) c->UseWin(w); }
    ~WinScope() {
      if (!set) return;
      Win* to = c->FindWin(c->focused_win_ != focus ? c->focused_win_ : prev);
      if (!to) to = c->FindWin(c->focused_win_);
      if (to) c->UseWin(to);
    }
    Controller* c;
    int prev, focus;
    Win* set;
  };
  Win* MakeWin(int space);  // Builds and shows a shell window.
  void ApplySidebarWidthHere();  // ApplySidebarWidth for win_ alone.
  void CloseWinTabs(Win* w);  // Its kept tabs move to another window; the rest are archived.
  std::vector<int> VisibleIdsOf(Win* w);
  bool IsUiBrowser(CefRefPtr<CefBrowser> browser) const;
  CefRect ContentRect();
  std::vector<int> VisibleIds();
  bool IsVisible(int id);
  CefRect RectFor(int id);
  void SyncWindows();
  CefRefPtr<CefBrowserView> CreateTabView(const std::string& url, int space, bool ghost = false);
  void EndGhostSession();
  void DropSpaceContext(int space);
  void SeedGhostTweaks();
  void IndexPage(Tab* tab);
  void SaveSlowSoon();
  void ShowTabWindow(Tab* tab);
  void HideTabWindow(Tab* tab);
  // Keys the tab only while Roar is the active app, unless |force| (the person asked to show Roar).
  void FocusTab(Tab* tab, bool force = false);
  std::string StateJson();
  std::string Suggest(const std::string& query);
  void SuggestPageText(const std::string& q, CefRefPtr<CefListValue> list, size_t& n);
  void ApplySettings(CefRefPtr<CefDictionaryValue> settings);
  void SaveSoon();
  void SaveNow();
  void AutoArchiveTick();
  void GitHubTick();
  void GmailOpenTick();
  // Claude Code sessions reported by the roar-mcp claude-hook (<data>/claude-sessions/*.json).
  void ClaudeTick(bool again = true);  // again: once more in 2 s.
  void HermesTick();
  void HermitTick();
  // Install counting (install_ping.h): at launch and when onboarding finishes. Public so its request can report back.
 public:
  void InstallPing();
  void InstallPingDone(int status, const std::string& version);
 private:
  void AgentStatsTick(CefRefPtr<CefListValue> sessions);  // controller_share.cc
  void AgentStatsVisit(Tab& tab);
  void AgentStatsFlush();  // controller_share.cc: unsaved badge counts to disk now.  // controller_share.cc: a page the person opened counts today for the badge.
  void HermesPoll(bool restart = false);
  void HermesAsk(int kind, const std::string& url);
  void HermesBuild(bool board);  // The poll's rows and status, built once the chain is done (controller_hermes.cc).
  void HermitPoll(bool restart = false);  // controller_hermit.cc
  void HermitAsk(int kind, const std::string& url);
  void HermitNext();
  void HermitBuild(bool poll);
  void HermitSoon();
  void HermitDone();
  void HermitStreamStart();
  CefRefPtr<CefListValue> claude_ = CefListValue::Create();
  std::string claude_sig_;
  std::map<std::string, std::string> claude_states_;  // Session id -> last state, for its notification.
  std::map<std::string, int> claude_turns_;  // Session id -> turns it had finished at the last read.
  std::set<std::string> claude_acked_;  // Sessions answered since their state last changed.
  std::set<std::string> claude_seen_;   // Sessions viewed in their full view since; they no longer count on the Dock badge.
  bool claude_hooks_ = false;
  CefRefPtr<CefListValue> chats_;  // Saved chats for the sidebar (ChatIndex), read from chats.json on first use.
  roar::AttachQueue claude_attach_;  // Tabs to attach to sessions New/Chat just started, by folder.
  // Starts the chosen agent CLI in |dir| (claude-ctl new); queues |tab| to attach once it reports,
  // and opens its full view when |open_view|. |done| gets claude-ctl's reply.
  void AgentStart(const std::string& dir, const std::string& prompt, std::vector<int> tabs, bool open_view,
                  std::function<void(const std::string&)> done = nullptr);
  void AgentScratch(const std::string& prompt, std::vector<int> tabs, bool open_view,
                    std::function<void(const std::string&)> done = nullptr);  // AgentStart in a new <data>/scratch folder.  // Any agent CLI's hooks installed.
  std::string agent_hooks_;  // roar-mcp agent-hooks status output: "<tool> <state>" lines.
  void SetAgentHooks(const std::string& out);
  // A CLI whose hooks are installed (current or outdated). Before the first status, every CLI counts.
  bool AgentConnected(const std::string& tool) const;
  // A sidebar card when a set-up CLI isn't connected or its hooks point at another Roar; snoozable.
  void CheckAgentHooks();
  int hook_card_ = 0;
  bool hooks_repaired_ = false;  // Outdated hooks were repointed at this Roar once this run.
  std::string agentmd_cache_;  // agentmd.list's last walk, for the sidebar's recent files.
  double agentmd_cache_at_ = 0;
  void MaybeQuit();

  CefRefPtr<Client> client_;
  std::vector<std::unique_ptr<Win>> wins_;
  Win none_;  // win_ before the first window and after the last one closes: a null shell.
  Win* win_ = &none_;
  bool started_ = false;  // Start has made the first window; OpenLink queues in pending_links_ until then.
  bool ping_wait_ = false;  // First launch: install counting waits until the welcome page is done (its switch).
  bool ping_busy_ = false;  // An install count is on its way; at most one per launch.
  std::vector<std::string> pending_links_;
  int next_win_ = 1;
  int focused_win_ = 0;  // The window the person last activated.
  // A tab was shown while Roar was in the background, so its window never became key, and Chromium (the
  // current window of chrome.tabs and windows) still has the tab shown before it.
  bool focus_owed_ = false;
  bool quitting_ = false;  // Quit: closing a shell quits instead of closing one window.
  CefRefPtr<CefWindow> command_window_;
  CefRefPtr<CefBrowserView> command_bar_;
  CefRefPtr<CefWindow> hint_window_;
  CefRefPtr<CefWindow> find_window_;
  CefRefPtr<CefBrowserView> find_;
  bool find_visible_ = false;
  int find_tab_ = 0;
  std::string find_text_;
  int find_count_ = 0;
  int find_active_ = 0;
  bool find_fresh_ = false;  // A new search that hasn't selected its first match yet.
  std::map<int, CefRefPtr<CefRegistration>> media_watchers_;  // By browser id.
  // Viewer key passthrough (key_passthrough.h), by browser id: the origin that asked plus why. A page
  // on another origin than the one that asked never inherits it.
  struct KeyPass {
    std::string origin;
    bool lock = false;   // ui/key-lock.js: navigator.keyboard.lock() while fullscreen.
    bool asked = false;  // The page's own keys.pass.
  };
  std::map<int, KeyPass> key_pass_;
  // Every list the setting held this run: a renderer launched under an older one marks its pages early (BrowserApp::
  // OnBeforeChildProcessLaunch), so OnPageStart takes the marker back from a site no longer listed.
  std::vector<std::string> key_pass_lists_;
  KeyPressLedger key_presses_;  // Each passed-through press reaches the page once (key_passthrough.h).
  bool PageTakesKey(CefRefPtr<CefBrowser> browser, int key, bool cmd, bool ctrl, bool alt, bool shift);
  // An extension's shortcut typed while Roar's own UI had the keyboard: the shown tab gets it (ext_shortcut.h).
  bool ForwardExtensionShortcut(const CefKeyEvent& event, bool cmd, bool ctrl, bool alt, bool shift);
  // Extensions' "current window" (ext_shown_shim.h): each tab browser's Chromium window id, asked once from its own
  // DevTools session, and the windows Roar showed, newest first, as {window id, ghost}.
  void NoteShownTab(Tab* tab);
  std::map<int, int> ext_window_of_;  // Browser id -> Chromium window id (-1: being asked).
  std::deque<std::pair<int, bool>> shown_windows_;
  std::vector<Download> downloads_;
  int next_download_ = 1;
  std::set<std::pair<int, std::string>> denied_downloads_;  // (CEF item id, url) the user refused.
  // ⌃Tab cycling: the most-recently-used order is frozen while the presses keep coming.
  std::vector<int> cycle_order_;
  std::map<int, double> cycle_saved_;
  // Automatic picture in picture: the tab it was opened for and that video's currentSrc; |entering| while the
  // request runs. Cleared by a manual toggle, so picture in picture the person opened is never closed for them.
  struct AutoPip {
    int tab = 0;
    std::string src;
    bool entering = false;
  } auto_pip_;
  void AutoPipLeave(int tab_id);
  void AutoPipReturn(int tab_id);
  void OnAutoPipResult(int tab_id, const std::string& result);
  size_t cycle_index_ = 0;
  double cycle_at_ = 0;
  CefRefPtr<CefWindow> ext_popup_;
  CefPoint ext_popup_anchor_;
  bool ext_popup_inspect_ = false;
  CefRefPtr<CefBrowserView> hint_;
  std::vector<Tab> tabs_;
  int next_id_ = 1;
  int ghost_session_ = 0;  // Counts ghost sessions; names the Ghost-<n> profile on stock CEF.
  int ghost_space_ = 0;  // The space the current ghost session copies (GhostSourceSpace).
  int ghost_tweaks_session_ = 0;  // The ghost session whose Site tweaks are set up (SeedGhostTweaks).
  std::set<int> stray_seen_;  // Browsers outside Roar whose first address was seen.
  std::set<int> unload_probing_;  // Tabs UnloadHiddenTabs is asking whether they are busy.
  std::vector<CefRefPtr<CefBrowser>> strays_held_;  // Strays a CDP client was attached to; PollDriven retries them.
  // Alerts agents sent through the MCP server (notify_user / ask_user), this session only.
  struct AgentAlert {
    int id = 0;
    std::string title, body, level, url, agent;
    int space = -1;        // The agent's space at the time; Open puts the URL there.
    int tab = 0;           // The tab an agent opened for the person: Open goes to it rather than opening the URL again.
    std::string key;       // ask_user's id from the MCP server, for agent.expire.
    std::string session;   // The agent session a done card came from (hook cards); Reply types into it.
    int pid = 0;           // notify_user's agent pid; the sidebar matches it to a session's term.pid.
    std::string owner;     // The roar-mcp connection's pid: its cards go when it ends, and its newer card supersedes them.
    std::string chat;      // The agent's folder name, when the sidebar finds no session for |pid|.
    double until = 0;      // When the card clears itself; 0: it waits (ask_user, Roar's own cards).
    bool auto_done = false;  // A done card the sidebar clears after auto_secs on screen (Settings > Notifications).
    int auto_secs = 0;
    std::vector<std::string> choices;
    double time = 0;
    CefRefPtr<Callback> answer;  // ask_user waits on this until the user picks.
    std::function<void(const std::string&)> on_answer;  // Roar's own cards (default browser).
  };
  std::vector<AgentAlert> agent_alerts_;
  int next_alert_id_ = 1;
  void ResolveAlert(int id, const std::string& result);
  void CapDoneCard(int id);
 public:
  static bool UiCdpForTests();
  void PaneNav(int tab, bool forward);
  bool ForeignUiNavigation(CefRefPtr<CefBrowser> browser, const std::string& url);
  bool HintNavigation(CefRefPtr<CefBrowser> browser, const std::string& url);
  void MakeHint();
 private:
  // Split view pairs: each pair of tabs shows side by side whenever either is active.
  struct SplitPair { int a = 0, b = 0; bool stacked = false; double ratio = 0.5; };
  std::vector<SplitPair> splits_;
  int pane_attaches_ = 0;  // ShowTabWindow re-attaches of an existing tab window (state: paneAttaches).
  SplitPair* SplitOf(int id);
  // The link marked as the first of two; one at a time. browser 0 = none.
  struct LinkMark { int browser = 0; std::string frame, url, text, page; };
  LinkMark link_mark_;
  bool LinkMarkedIn(CefRefPtr<CefBrowser> browser);
  void SetLinkMark(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, const std::string& url, const std::string& text, bool from_menu);
  void ClearLinkMark();
  // The two links a right-clicked selection holds: as the page reported them, then as the open menu offers them.
  struct LinkSelection { int browser = 0; std::string frame, a, b; double at = 0; };
  LinkSelection link_selection_, link_menu_;
  std::vector<std::pair<int, std::string>> test_menu_;  // ROAR_MENU_TEST only: command ids and labels.
  CefRefPtr<CefRunContextMenuCallback> test_menu_callback_;
  void SetSplitRatio(double ratio);
  bool Pair(int a, int b, bool stacked);  // Takes both tabs out of any other pair first.
  void Unsplit(int id);  // Separates the pair holding |id|; 0 = the pair on screen.
  void SyncDivider();
  void LayoutSplit();  // A ratio change: moves the two panes, never re-attaches them.
  void SyncPaneNav(Tab* tab);
  void AskDefaultBrowser();
  void TimeAlert(AgentAlert& a, const NotifyPref& p);  // Sets how |a| clears itself (NotifyTiming).
 public:
  // An opt-in notification of |type| (notify_prefs.h): a sidebar card, and a macOS one while Roar is in the background.
  void Notice(const std::string& type, const std::string& title, const std::string& body);
 private:
  void SyncAlertBadge();
  void ClaudeAlert(CefRefPtr<CefDictionaryValue> d);
  std::map<std::string, int> claude_cards_;  // Session id -> its needs-you/done sidebar card.
  // One roar-mcp connection's space for its next createTarget (agent.space); used once.
  bool sidebar_push_pending_ = false;
  std::string ClaudeRename(int pid, const std::string& sid);  // The name /rename gave a running Claude Code session, "" for none.
  std::map<int, std::pair<std::filesystem::file_time_type, CefRefPtr<CefDictionaryValue>>> claude_pids_;  // Claude Code's own <pid>.json: mtime, parsed.
  std::map<std::string, std::string> claude_renames_;              // Session -> its /rename name as last seen.
  std::map<std::string, std::set<std::string>> claude_sent_names_;  // Session -> names Roar itself sent it as /rename.
  std::map<std::string, std::pair<std::filesystem::file_time_type, CefRefPtr<CefDictionaryValue>>> claude_files_;  // ClaudeTick: session file -> mtime, parsed.
  std::vector<CefRefPtr<CefDictionaryValue>> hermes_rows_;  // Sessions and cards on the Hermes server, as ClaudeTick lists them.
  std::vector<HermesSession> hermes_sessions_;  // The last session list, while its chats and the board are read.
  std::vector<size_t> hermes_checks_;           // Indexes into it of chats still to ask about, the next one last.
  std::string hermes_base_, hermes_status_;
  CefRefPtr<CefURLRequest> hermes_request_;
  int hermes_generation_ = 0, hermes_failures_ = 0, hermes_board_skip_ = 0;
  std::vector<HermesCard> hermes_cards_;      // The last board's running and blocked cards, while their chats are looked up.
  std::vector<std::string> hermes_tasks_;      // Card ids queued for their task lookup, the next one last.
  std::map<std::string, std::pair<double, HermesCardChat>> hermes_chats_;  // Card id -> (run started, its worker's chat).
  int hermes_task_skip_ = 0;                   // A 404 on a task: no links, so the queue waits this many polls.
  double hermes_asked_ = 0;
  std::vector<CefRefPtr<CefDictionaryValue>> hermit_rows_;  // Sessions and cards on the Hermit service, as ClaudeTick lists them.
  std::vector<HermitSession> hermit_sessions_;  // The last session list.
  std::vector<HermitCard> hermit_cards_;        // The last board.
  std::set<std::string> hermit_active_;         // Sessions mid-turn, from /session/active and the turn events since.
  std::map<std::string, std::pair<int, double>> hermit_turns_;  // Session -> (its newest turn event, when), till a read covers it.
  std::map<std::string, std::map<std::string, std::string>> hermit_asks_;  // Session -> "p:"/"f:" + request id -> HermitAskWord.
  std::map<std::string, std::string> hermit_steps_;  // Session -> the tool its turn is using.
  std::map<std::string, double> hermit_heard_;       // Session -> its last event.
  bool hermit_show_ = false;  // A ClaudeTick for changed rows is on its way.
  std::vector<std::pair<int, std::string>> hermit_checks_;  // (kind, session) still to ask about, the next one last.
  std::string hermit_base_, hermit_status_, hermit_auth_;  // hermit_auth_: the Authorization header, in memory only.
  int hermit_key_ = -1;  // Whether a service password is in the Keychain: -1 not looked yet (hermit.keySet/keyHas keep it).
  CefRefPtr<CefURLRequest> hermit_request_, hermit_stream_;
  int hermit_generation_ = 0, hermit_failures_ = 0, hermit_board_skip_ = 0;
  bool hermit_board_ = false, hermit_soon_ = false, hermit_again_ = false;
  double hermit_asked_ = 0, hermit_active_asked_ = 0, hermit_stream_heard_ = 0;
  std::map<std::string, std::string> mcp_tokens_;  // roar-mcp owner pid -> the token it got from agent.hello.
  std::map<std::string, int> claude_idle_gen_;  // Per session, bumped on every state change: a stale close-pages timer does nothing.
  std::string cdp_token_;  // This launch's CDP token (<data>/cdp-token); agent.hello must present it.
  // Tabs closed together, filed in Recently Closed when the outermost CloseScope ends (FileClosed): a group that
  // went with its tabs as one entry, a space's tabs (space >= 0) as one, the rest one by one.
  struct ClosedBatch {
    std::map<int, size_t> order;  // Tab id -> its place in tabs_ when the scope began.
    std::vector<std::pair<size_t, SavedTab>> tabs;
    std::map<int, TabGroup> groups;  // Snapshots of the closed tabs' groups and the groups they sit in.
    std::set<int> dropped;  // Groups that went because their tabs did.
    int space = -1;
    bool removed = false;  // The space itself went too.
    Space space_info;
  };
  struct CloseScope {
    explicit CloseScope(Controller* c, int space = -1, bool removed = false);
    ~CloseScope();
    Controller* c;
    bool outer;
    ClosedBatch batch;
  };
  ClosedBatch* closed_ = nullptr;
  void RecordClosed(const Tab& tab);
  void FileClosed(ClosedBatch& b);
  struct TargetClaim { std::string owner; int space = -1; double expires = 0; std::string group, url; } target_claim_;  // group: tab group name; url: the page new_page asked for.
  // One tab group per agent task: a roar-mcp connection's pages in a space all go to one group, held (even while
  // empty) until the connection lets go (done card, idle, exit). auto_name: the site name Roar gave it, which the
  // agent's first group name replaces.
  struct TaskGroup { int id = 0; std::string auto_name, last_name; };
  std::map<std::pair<std::string, int>, TaskGroup> task_groups_;  // (owner, space) -> its task's group.
  int TaskGroupFor(const std::string& owner, int space, const std::string& name, const std::string& url);
  bool HeldByTask(int group) const;
  void ReleaseAgentPages(const std::string& owner);  // Closes the tabs that connection opened.
  // Settings > Agents > Where agents browse, as this Roar applies it: "any" (a headless Roar: the background one),
  // "off" (the person's Roar set to In the background: agents get none of it) or "with-you" (the person's Roar,
  // agents' tabs in their session).
  std::string AgentScreenMode();
  bool cdp_on_ = false;                 // Whether the CDP HTTP port is listening now.
  std::unique_ptr<DictationEngine> dictation_;  // roar-dictate, started on first use.
  int dictation_gen_ = 0;               // Lines from an engine that was since stopped are dropped.
  bool dictation_ready_ = false, dictation_want_start_ = false;
  std::string dictation_state_ = "idle", dictation_detail_;  // idle, downloading, preparing, loading, listening, transcribing, error
  double dictation_progress_ = 0;
  void DictationEnsure();
  void DictationSet(const std::string& state, const std::string& detail = "");
  void (*cdp_http_)(int port) = nullptr;  // Roar's CEF patch: opens (port) or closes (0) it live.
  void (*cdp_detach_hidden_)() = nullptr;  // Roar's CEF patch: drops CDP clients from targets AgentMayReach now refuses.
  void SetCdp(bool on);
  struct NativeExt {
    std::string path;
    bool agents = false;  // In a space agents can reach.
  };
  std::map<std::string, NativeExt> native_exts_;              // Installed extensions, by id.
  std::map<std::string, std::set<std::string>> native_apps_;  // Installed extension -> the apps Chrome's manifests name for it.
  std::set<std::string> native_ids_, native_skipped_;         // Extensions that can or could connect in this run; logged files.
  bool native_any_ = false, native_soon_ = false;
  std::string native_state_;
  std::set<std::string> native_may_;  // Extensions the last sync let connect through a copy.
  std::map<int, std::pair<std::string, std::map<std::string, std::string>>> native_saved_;  // Space not open yet -> its files' stamp, extensions.
  std::map<int, CefRefPtr<CefRegistration>> ext_watch_;
  std::map<std::string, std::string> SpaceExtensions(int space);
  std::string ExtensionName(const std::string& id);
  int gmail_refresh_gen_ = 0;  // Debounces refreshes while the mail tab navigates.
  int command_height_ = 0;
  bool command_new_tab_ = true;
  bool command_ghost_ = false;  // The command bar opens a ghost tab.
  bool command_visible_ = false;
  bool sidebar_drag_poll_ = false;
  bool save_pending_ = false;
  bool slow_save_pending_ = false;
  bool closing_ = false;
  int hint_generation_ = 0;
  int live_browsers_ = 0;
  std::map<int, CefRefPtr<CefBrowser>> browsers_;  // Every live browser, Roar's or not.

  struct PendingExtract {
    int tab_id;
    std::string target;
    std::string prompt;  // claude: typed after the page's @-mention, then Enter.
  };
  std::map<std::string, PendingExtract> extracts_;
  std::map<int, std::string> mail_acts_;  // Tab id -> Gmail action (delete/read/move) to run once its thread loads.
  // One off-screen Gmail inbox per "<space> /mail/u/N": delete and mark read run there,
  // one action at a time, so the user's tabs never change.
  struct MailPage {
    CefRefPtr<CefBrowser> browser;
    bool created = false, loading = true, busy = false;
    std::deque<std::string> queue;  // "<action> <ids>"
    double last = 0;                // Last use; idle pages close after kMailPageIdleSecs.
    double run_at = 0;              // When the running action started.
  };
  std::map<std::string, MailPage> mail_pages_;
  friend void CloseIdleMailPage(const std::string& key);
  MailPage* MailPageOf(CefRefPtr<CefBrowser> browser);
  void WarmMailPage(int space, const std::string& account);
  void RunMailPage(MailPage& page);
  std::map<int, std::string> llm_fills_;
  std::string next_ask_llm_;  // The AI name the next NewTab is an Ask for (ExtractActive sets it).
  std::map<std::string, CefRefPtr<Callback>> chat_tabs_;  // "chat:<nonce>" extract target -> chat.tab query.  // Tab id -> text to put in its chat box.
  struct PendingIndex {
    int tab_id;
    std::string url;  // The page the nonce was issued to.
  };
  std::map<std::string, PendingIndex> indexes_;
  std::map<int, CefRefPtr<CefRequestContext>> contexts_;
  std::set<int> ready_spaces_;  // Spaces whose profile has finished loading.
  StartTab start_tab_;  // The launch start tab, until used (start_tab.h).
};

}  // namespace roar
