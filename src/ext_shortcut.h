// Extension keyboard shortcuts (chrome.commands) as chrome.commands.getAll() reports them. Chromium only hears a
// shortcut in the window of a web tab. When Roar's own UI has the keyboard (the sidebar, the command bar, Find, an
// extension's popup), ⇧⌘L went nowhere: Bitwarden never filled. Roar matches the key against the shortcuts the
// extensions report and sends it to the tab the person sees (Controller::ForwardExtensionShortcut).
// Header-only and CEF-free so tests/ext_shortcut_test.cc can check it standalone.
#pragma once

#include <string>

namespace roar {

// Whether |shortcut| names this key press. Mac shortcuts come as symbols ("⇧⌘L", "⌥⇧9", "⌃⇧K": ⌃ is the Control
// key), Windows ones as text ("Ctrl+Shift+L"). |key| is the Windows virtual key code (letters and digits are their
// upper-case characters), |cmd| is ⌘ on Mac and Ctrl on Windows. Keys other than letters, digits, comma, period
// and Space never match, and neither does an empty shortcut (the extension has none set).
inline bool ShortcutMatches(const std::string& shortcut, int key, bool cmd, bool ctrl, bool alt, bool shift) {
  bool want_cmd = false, want_ctrl = false, want_alt = false, want_shift = false;
  std::string rest = shortcut;
  auto take = [&](const std::string& token, bool& flag) {
    if (rest.rfind(token, 0) != 0) return false;
    flag = true;
    rest.erase(0, token.size());
    return true;
  };
  for (bool more = true; more && !rest.empty();)
    more = take("⌘", want_cmd) || take("⌃", want_ctrl) || take("⌥", want_alt) || take("⇧", want_shift) ||
           take("Command+", want_cmd) || take("MacCtrl+", want_ctrl) ||
#ifdef _WIN32
           take("Ctrl+", want_cmd) ||
#else
           take("Ctrl+", want_ctrl) ||
#endif
           take("Alt+", want_alt) || take("Option+", want_alt) || take("Shift+", want_shift);
  int want_key = 0;
  if (rest.size() == 1) {
    char c = rest[0];
    if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) want_key = c;
    else if (c == ',') want_key = 0xBC;
    else if (c == '.') want_key = 0xBE;
  } else if (rest == "Comma") {
    want_key = 0xBC;
  } else if (rest == "Period") {
    want_key = 0xBE;
  } else if (rest == "Space") {
    want_key = 0x20;
  }
  // A shortcut needs ⌘ or ⌃ (Chromium refuses others but media keys), so a bare letter never matches.
  if (!want_key || !(want_cmd || want_ctrl)) return false;
  return key == want_key && cmd == want_cmd && ctrl == want_ctrl && alt == want_alt && shift == want_shift;
}

}  // namespace roar
