// Persistent browser state: open tabs, archived tabs, history, settings.
// Stored as JSON in ~/Library/Application Support/Roar/state.json.
#pragma once

#include <map>
#include <set>
#include <string>
#include <vector>

#include "include/cef_values.h"
#include "settings.h"

namespace roar {

struct SavedTab {
  std::string url;
  std::string title;
  bool pinned = false;
  double last_active = 0;  // Unix seconds.
  int space = 0;
  int group = 0;
  std::string icon;  // A pinned tab's custom icon: an emoji or an image URL.
  std::string favicon;  // Last seen, so an unloaded tab still shows it after launch.
  bool agent = false;  // An agent opened or acted on it (agent_mark.h).
  double agent_last = 0;
  std::string name;  // Given in Roar (rename): shown instead of the page title.
  std::string ask_llm;  // An Ask-about-this-page tab's AI, so it lists under AI after a restore too.
  int win = 0;  // Its window's place in the session (0: the first, and every tab saved before windows were).
};

// A named, colored set of tabs in one space. A pinned group's tabs come back
// on launch and ignore ⌘W, like pinned tabs; an unpinned group goes away with
// its tabs.
struct TabGroup {
  int id = 0;
  std::string name;
  std::string color;
  int space = 0;
  bool pinned = false;
  bool collapsed = false;
  int parent = 0;  // The group it is nested in (a folder in a folder); 0 is top level, same space.
};


struct HistoryEntry {
  std::string title;
  int visits = 0;
  double last_visit = 0;
  int space = 0;
};

struct LiveItem {
  std::string title;
  std::string url;
  std::string detail;  // Repository and number, e.g. "owner/repo #42".
  int account = 0;     // Mail only: position in GmailFeed::accounts.
};

// A Space is a named set of tabs with its own cookies and storage. Space 0
// uses the default profile; the others get a profile under Spaces/<id>.
struct Space {
  int id = 0;
  std::string name;
  std::string color;  // CSS color for the space dot and accent; empty uses the default.
  std::vector<std::string> pinned_extensions;  // Extension ids shown in the sidebar.
  bool agents = true;  // CDP clients (agents) may see and open this space's tabs.
  std::string icon;  // An emoji shown in place of the space's dot; empty shows the dot.
  bool fill_gone = false;  // Chromium's password manager and autofill hold nothing here, so their pages are closed.
  bool fill_none = false;  // Found nothing once; a second launch must agree, as a store that failed to load looks empty too.
  bool fill_told = false;  // The card about what they still hold was shown.
};

// History, the archive and page text are kept per space, so one space's
// browsing never surfaces in another's suggestions.
// A Recently Closed entry: one tab, or a unit that comes back whole (Controller::RestoreArchived).
struct ArchivedTab {
  std::string url;    // A tab; empty for a unit.
  std::string title;  // A tab's title, a group's or space's name.
  double archived_at = 0;
  int space = 0;
  // "" one tab; "group": a group closed as a whole (Close group, Close all tabs, its last tab);
  // "space": a space's tabs closed together, or the space removed (removed).
  std::string kind;
  std::vector<SavedTab> tabs;  // A unit's tabs in sidebar order; SavedTab::group is an id in `groups` or a group still open.
  std::vector<TabGroup> groups;  // Snapshots with their own ids, parents before children.
  Space space_info;  // kind "space": the space as it was, so a removed one comes back with its own id (and profile).
  bool removed = false;
};

// Visible text of a page, kept for full-text search in the command bar.
struct PageText {
  std::string title;
  std::string text;
  double indexed_at = 0;
  int space = 0;
  std::string url;
};

// Key for history and pages: the URL itself in space 0 (the format before
// spaces had their own), "<space>\t<url>" elsewhere.
std::string SpaceKey(int space, const std::string& url);

struct GmailAccount {
  std::string address;
  int index = 0;  // The /mail/u/<index>/ slot Google gave this login.
  int unread = 0;
};

struct GmailFeed {
  std::vector<GmailAccount> accounts;  // Every signed-in account, in Google's order.
  std::vector<LiveItem> items;  // All accounts' unread mail.
  std::string status;  // Empty when the last refresh succeeded.
  int unread = 0;
  bool signed_out = false;  // Last refresh got 401/403.
  std::string account;  // The address the feed is for.
};

class State {
 public:
  static State& Get();

  void Load();
  void Save();
  std::string Dir() const;
  static inline bool recheck_fill = false;  // A restore just went in: Load() forgets fill_gone.
  // Chromium profile dir for a space. Chrome-style CEF only creates profiles
  // that sit directly in the root cache path, so spaces are <data>/Space-<id>.
  std::string ProfileDir(int space) const;
  // A never-used space id: skips ids whose profile is still on disk (an older backup can lower next_space_id).
  int NewSpaceId();

  std::vector<SavedTab> tabs;
  // Unpinned tabs open at the last quit, for History > Reopen Last Session (not saved).
  std::vector<SavedTab> last_session;
  int active_index = 0;
  std::vector<ArchivedTab> archive;
  std::map<std::string, HistoryEntry> history;
  std::vector<LiveItem> github_items;
  std::string github_status;  // Empty when the last refresh succeeded.
  // Each space reads Gmail with its own profile's login.
  std::map<int, GmailFeed> gmail;
  // Outlook web host each space is signed in to (RefreshOutlook); absent when signed out.
  std::map<int, std::string> outlook;
  std::map<int, GmailFeed> outlook_mail;  // Unread inbox per space; missing when the last read failed.
  // The space the GitHub folder belongs to: the first one it loaded in, or -1.
  int github_space = -1;
  Settings settings;
  std::vector<Space> spaces;
  int active_space = 0;
  int next_space_id = 1;
  std::vector<TabGroup> groups;
  int next_group_id = 1;
  // True when the group or a group it is nested in is pinned: nested groups follow their top group.
  bool GroupPinned(int id);
  TabGroup* FindGroup(int id);  // Never reused, so a new space never inherits an old profile.
  std::map<std::string, PageText> pages;
  bool pages_dirty = false;  // Page text changed since the last SavePages.
  // Zoom level (Chromium's logarithmic scale, 0 = 100%) per host; hosts at 100% are absent.
  std::map<std::string, double> zoom;

  void SaveHistory();
  void SavePages();
  void SetPageText(int space, const std::string& url, const std::string& title, const std::string& text);
  Space* FindSpace(int id);
  std::vector<std::string>& ActivePins() { return FindSpace(active_space)->pinned_extensions; }

  void RecordVisit(int space, const std::string& url, const std::string& title);
  void AddArchived(int space, const std::string& url, const std::string& title);
  void AddArchived(ArchivedTab unit);  // A group or space, newest first like a tab.
  // Whether `space`'s Recently Closed lists the entry: its own space's, and a removed space's in every space
  // (it has none of its own to show in until it comes back).
  bool ArchiveShown(const ArchivedTab& a, int space);

 private:
  State() = default;
  // Pinned groups (or groups inside one) that held tabs at launch or the last save: Save's lost-pins guard.
  std::set<int> filled_pinned_groups_;
  std::set<int> FilledPinnedGroups();
};

// A Recently Closed entry's label in menus: a tab's title, or "Name (3 tabs)".
std::string ArchiveLabel(const ArchivedTab& a);

double NowSeconds();
std::string ReadFile(const std::string& path);  // "" when missing.
std::string Home();

}  // namespace roar
