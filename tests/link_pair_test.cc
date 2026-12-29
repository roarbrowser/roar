// LinkLabel (src/link_pair.h): a page's link text made safe for a menu. No CEF.
#include <cstdio>

#include "link_pair.h"

static int failed = 0;
static void Is(const std::string& got, const std::string& want, const char* what) {
  bool ok = got == want;
  printf("%s %s%s\n", ok ? "ok  " : "FAIL", what, ok ? "" : (" (" + got + ")").c_str());
  failed += !ok;
}

int main() {
  using roar::LinkLabel;
  Is(LinkLabel("First story", "a.com"), "First story", "plain text stays");
  Is(LinkLabel("  a\n\t b  ", "a.com"), "a b", "one line, single spaces");
  Is(LinkLabel("", "a.com"), "a.com", "no text: the host");
  Is(LinkLabel(" \n\u200b", "a.com"), "a.com", "only invisible text: the host");
  Is(LinkLabel("Q&A", "a.com"), "Q&&A", "an ampersand is doubled");
  Is(LinkLabel("\u202Egnp.exe\u202C\u2066x", "a.com"), "gnp.exex", "direction marks are dropped");
  Is(LinkLabel("\x01" "a\x7f" "b\u0085c", "h"), "a b c", "control characters are spaces");
  Is(LinkLabel(std::string(60, 'x'), "h"), std::string(39, 'x') + "…", "long text is cut");
  Is(LinkLabel(std::string(40, 'x'), "h"), std::string(40, 'x'), "forty characters fit");
  std::string e, e39;
  for (int i = 0; i < 60; ++i) { e += "é"; if (i < 39) e39 += "é"; }
  Is(LinkLabel(e, "h"), e39 + "…", "cut between characters, not bytes");
  Is(LinkLabel("a\xC3", "h"), "a", "a cut-off byte is dropped");
  Is(LinkLabel("日本語 😀", "h"), "日本語 😀", "other scripts and emoji stay");
  return failed ? 1 : 0;
}
