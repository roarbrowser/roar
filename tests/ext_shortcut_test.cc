// Standalone check for extension shortcut matching (src/ext_shortcut.h): scripts/test-ext-shortcut.sh
#include <cstdio>
#include <string>

#include "ext_shortcut.h"

static int failures = 0;
static void Expect(bool ok, const char* what) {
  if (!ok) ++failures, std::printf("FAIL %s\n", what);
}

int main() {
  using namespace roar;
  // As chrome.commands.getAll() reports them on a Mac.
  Expect(ShortcutMatches("⇧⌘L", 'L', true, false, false, true), "Bitwarden's ⇧⌘L matches ⇧⌘L");
  Expect(!ShortcutMatches("⇧⌘L", 'L', true, false, false, false), "⌘L alone is not ⇧⌘L (it is Roar's address bar)");
  Expect(!ShortcutMatches("⇧⌘L", 'L', true, false, true, true), "⌥⇧⌘L is not ⇧⌘L");
  Expect(!ShortcutMatches("⇧⌘L", 'K', true, false, false, true), "another letter does not match");
  Expect(ShortcutMatches("⌥⇧9", '9', false, false, true, true) == false, "⌥⇧9 has no ⌘ or ⌃: not a shortcut Roar forwards");
  Expect(ShortcutMatches("⌃⇧K", 'K', false, true, false, true), "⌃ is the Control key (MacCtrl)");
  Expect(!ShortcutMatches("⌃⇧K", 'K', true, false, false, true), "⌃⇧K is not ⇧⌘K");
  Expect(ShortcutMatches("⇧⌘9", '9', true, false, false, true), "digits match");
  Expect(ShortcutMatches("⌥⌘,", 0xBC, true, false, true, false), "a comma matches its key code");
  Expect(ShortcutMatches("⇧⌘Period", 0xBE, true, false, false, true), "a named period matches");
  Expect(ShortcutMatches("⌃Space", 0x20, false, true, false, false), "Space matches");
  Expect(!ShortcutMatches("", 'L', true, false, false, true), "no shortcut set never matches");
  Expect(!ShortcutMatches("⇧⌘↑", 0x26, true, false, false, true), "keys Roar does not know never match");
  Expect(!ShortcutMatches("⇧⌘LL", 'L', true, false, false, true), "trailing junk never matches");
  // Text forms, as Windows reports them and as manifests spell them.
#ifdef _WIN32
  Expect(ShortcutMatches("Ctrl+Shift+L", 'L', true, false, false, true), "Ctrl+Shift+L is the ⌘ key on Windows");
#else
  Expect(ShortcutMatches("Command+Shift+L", 'L', true, false, false, true), "Command+Shift+L");
  Expect(ShortcutMatches("MacCtrl+Shift+K", 'K', false, true, false, true), "MacCtrl+Shift+K");
  Expect(ShortcutMatches("Ctrl+Shift+K", 'K', false, true, false, true), "Ctrl on a Mac is the Control key here");
#endif
  Expect(ShortcutMatches("Alt+Shift+l", 'L', false, false, true, true) == false, "Alt+Shift alone is not forwarded");
  if (failures) return std::printf("%d failed\n", failures), 1;
  std::printf("all passed\n");
  return 0;
}
