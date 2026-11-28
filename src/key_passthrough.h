// Viewer key passthrough: a remote screen viewer on a listed origin gets ⌘Q, ⌘W, ⌘H and ⌘M as key
// events instead of Roar quitting, closing the tab, hiding or minimizing. Roar hands them over while
// the page holds Keyboard Lock (ui/key-lock.js reports navigator.keyboard.lock() in fullscreen) or
// has asked for them itself with roarQuery({request: '{"cmd":"keys.pass","on":true}'}), for example
// while its canvas has focus. ⌘Tab never reaches an app: macOS takes it first.
// Header-only and CEF-free so tests/key_passthrough_test.cc can check it standalone.
#pragma once

#include <cctype>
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

}  // namespace roar
