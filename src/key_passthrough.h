// Viewer key passthrough: a remote screen viewer on a listed origin gets ⌘Q, ⌘W, ⌘H and ⌘M as key
// events instead of Roar quitting, closing the tab, hiding or minimizing. Roar hands them over while
// the page holds Keyboard Lock (ui/key-lock.js reports navigator.keyboard.lock() in fullscreen) or
// has asked for them itself with roarQuery({request: '{"cmd":"keys.pass","on":true}'}), for example
// while its canvas has focus. ⌘Tab never reaches an app: macOS takes it first.
// Header-only and CEF-free so tests/key_passthrough_test.cc can check it standalone.
#pragma once

#include <algorithm>
#include <cctype>
#include <cmath>
#include <deque>
#include <string>

namespace roar {

// The origin of an http(s) URL, lowercased and without a default port: "https://a.b:8443/x" ->
// "https://a.b:8443". "" for any other scheme and for a URL with user info.
inline std::string UrlOrigin(const std::string& url) {
  std::string lower;
  for (char c : url) lower += static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  std::string scheme = lower.rfind("https://", 0) == 0 ? "https" : lower.rfind("http://", 0) == 0 ? "http" : "";
  if (scheme.empty()) return "";
  size_t start = scheme.size() + 3;
  size_t end = lower.find_first_of("/?#", start);
  std::string host = lower.substr(start, end == std::string::npos ? std::string::npos : end - start);
  if (host.empty() || host.find('@') != std::string::npos) return "";
  size_t colon = host.rfind(':');
  if (colon != std::string::npos && host.find(']', colon) == std::string::npos) {
    std::string port = host.substr(colon + 1);
    if ((scheme == "https" && port == "443") || (scheme == "http" && port == "80") || port.empty()) host.resize(colon);
  }
  return scheme + "://" + host;
}

// Whether |origin| is on the saved list: origins split by commas, spaces or new lines. A listed entry
// may carry a trailing slash or path; only its origin counts. An empty list turns passthrough off.
inline bool OriginListed(const std::string& list, const std::string& origin) {
  if (origin.empty()) return false;
  std::string item;
  for (size_t i = 0; i <= list.size(); ++i) {
    char c = i < list.size() ? list[i] : '\n';
    if (c == ',' || std::isspace(static_cast<unsigned char>(c))) {
      if (!item.empty() && UrlOrigin(item) == origin) return true;
      item.clear();
    } else {
      item += c;
    }
  }
  return false;
}

// The keys that go to the page: ⌘ with Q, W, H or M (Windows key codes; ⌘ is Ctrl on Windows)
// and no other modifier, so ⇧⌘W and ⌥⌘H stay Roar's.
inline bool IsPassthroughKey(int key, bool cmd, bool ctrl, bool alt, bool shift) {
  return cmd && !ctrl && !alt && !shift && (key == 'Q' || key == 'W' || key == 'H' || key == 'M');
}

// Makes each ⌘Q, ⌘W, ⌘H or ⌘M press reach the page exactly once, never the menu. A press takes one of two ways:
//  - the page has it first (OnKey lets it through: PageGot), then Chromium may send it back to the app menu
//    unhandled (MenuSaw says kBack: the menu does nothing);
//  - the menu has it first (MenuSaw says kForward: Roar sends it to the page through CDP), then that CDP copy
//    passes OnKey (PageGot says false: not a new press). Should Chromium ever send the copy back to the menu, it
//    is kBack like any press the page had, so a copy never makes another copy.
// Times are NSEvent timestamps (seconds since boot); |now| is the same clock. A press without an NSEvent in OnKey
// (time 0) matches the menu's event within half a second. Entries older than 2 s are dropped.
class KeyPressLedger {
 public:
  enum class Menu { kSeen, kBack, kForward };

  // OnKey let a press through to the page. False for Roar's own CDP copy of one the menu saw first; with its own
  // NSEvent time, the copy waits in passed_ like a press, in case Chromium sends it back. A copy without one is
  // left out: a send-back carries the native event, and matching by time could swallow the next real press.
  bool PageGot(int browser, int key, double time, double now) {
    Prune(now);
    auto own = std::find_if(forwarded_.begin(), forwarded_.end(), [&](const Press& p) { return p.browser == browser && p.key == key; });
    if (own != forwarded_.end()) {
      forwarded_.erase(own);
      if (time) passed_.push_back({browser, key, time, true, now});
      return false;
    }
    passed_.push_back({browser, key, time ? time : now, time != 0, now});
    ++native;
    return true;
  }

  // The app menu matches the key-down event at |time|: answered before (kSeen), back from the page (kBack), or
  // new, so the caller sends it on (kForward, recorded here). Oldest first, each press once: repeats pair up.
  Menu MenuSaw(int browser, int key, double time, double now) {
    Prune(now);
    if (std::find(seen_.begin(), seen_.end(), time) != seen_.end()) return Menu::kSeen;
    seen_.push_back(time);
    if (seen_.size() > 32) seen_.pop_front();
    auto back = std::find_if(passed_.begin(), passed_.end(), [&](const Press& p) {
      return p.browser == browser && p.key == key && (p.exact ? p.time == time : std::fabs(p.time - time) < 0.5);
    });
    if (back != passed_.end()) return passed_.erase(back), ++matched, Menu::kBack;
    forwarded_.push_back({browser, key, time, true, now});
    ++forwarded;
    return Menu::kForward;
  }

  int native = 0, matched = 0, forwarded = 0;  // Counts, for tests.

 private:
  struct Press {
    int browser, key;
    double time;
    bool exact;
    double at;
  };
  void Prune(double now) {
    for (auto* list : {&passed_, &forwarded_})
      list->erase(std::remove_if(list->begin(), list->end(), [&](const Press& p) { return p.at < now - 2; }), list->end());
  }
  std::deque<Press> passed_, forwarded_;
  std::deque<double> seen_;
};

}  // namespace roar
