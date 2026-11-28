// Standalone check for the viewer key passthrough rules (src/key_passthrough.h): scripts/test-key-passthrough.sh
#include <cstdio>
#include <string>

#include "key_passthrough.h"
#include "settings.h"

static int failures = 0;
static void Expect(bool ok, const char* what) {
  if (!ok) ++failures, std::printf("FAIL %s\n", what);
}

int main() {
  using namespace roar;
  Expect(UrlOrigin("https://viewer.example/screen?mac=m1") == "https://viewer.example", "origin drops the path");
  Expect(UrlOrigin("HTTPS://Viewer.Example:443/") == "https://viewer.example", "origin lowercases and drops port 443");
  Expect(UrlOrigin("http://127.0.0.1:8123/x") == "http://127.0.0.1:8123", "origin keeps a non-default port");
  Expect(UrlOrigin("http://[::1]:80/") == "http://[::1]", "origin drops port 80 after an IPv6 host");
  Expect(UrlOrigin("http://[::1]/") == "http://[::1]", "an IPv6 host without a port");
  Expect(UrlOrigin("https://viewer.example.evil.example/") == "https://viewer.example.evil.example", "a longer host is its own origin");
  Expect(UrlOrigin("https://viewer.example@evil.example/").empty(), "user info gives no origin");
  Expect(UrlOrigin("roar://ui/settings.html").empty() && UrlOrigin("file:///tmp/a.html").empty() && UrlOrigin("").empty(),
         "non-http(s) URLs give no origin");

  Expect(Settings().key_passthrough.empty(), "the list starts empty: passthrough is off by default");
  Expect(!OriginListed(Settings().key_passthrough, "https://viewer.example"), "no site is listed by default");
  const std::string def = "https://viewer.example";
  Expect(OriginListed(def, "https://viewer.example"), "a listed origin matches");
  Expect(!OriginListed(def, "http://viewer.example"), "plain http is another origin");
  Expect(!OriginListed(def, "https://viewer.example:8443"), "another port is another origin");
  Expect(!OriginListed(def, "https://evil.example"), "other sites are not listed");
  Expect(!OriginListed(def, "https://viewer.example.evil.example"), "a lookalike host is not listed");
  Expect(!OriginListed("", "https://viewer.example"), "an empty list turns passthrough off");
  Expect(!OriginListed(def, ""), "a page without an origin is never listed");
  Expect(OriginListed("https://a.example/, http://127.0.0.1:9000\nhttps://viewer.example/screen", "https://viewer.example"),
         "entries split by commas, spaces and lines; a path on an entry is ignored");
  Expect(OriginListed("https://a.example/, http://127.0.0.1:9000", "http://127.0.0.1:9000"), "a later entry matches");

  Expect(IsPassthroughKey('Q', true, false, false, false) && IsPassthroughKey('W', true, false, false, false) &&
             IsPassthroughKey('H', true, false, false, false) && IsPassthroughKey('M', true, false, false, false),
         "⌘Q, ⌘W, ⌘H and ⌘M pass");
  Expect(!IsPassthroughKey('T', true, false, false, false) && !IsPassthroughKey('L', true, false, false, false),
         "other ⌘ keys stay Roar's");
  Expect(!IsPassthroughKey('W', true, false, false, true), "⇧⌘W (close window) stays Roar's");
  Expect(!IsPassthroughKey('H', true, false, true, false), "⌥⌘H stays Roar's");
  Expect(!IsPassthroughKey('Q', true, true, false, false), "⌃⌘Q (lock screen) stays the system's");
  Expect(!IsPassthroughKey('Q', false, false, false, false), "a plain Q is just typing");

  {  // The page first, then Chromium sends the same NSEvent back to the menu: once to the page, never to the menu.
    KeyPressLedger l;
    Expect(l.PageGot(1, 'Q', 100.0, 100.0), "page first: a new press");
    Expect(l.MenuSaw(1, 'Q', 100.0, 100.2) == KeyPressLedger::Menu::kBack, "page first: the menu knows it came back");
    Expect(l.MenuSaw(1, 'Q', 100.0, 100.3) == KeyPressLedger::Menu::kSeen, "the menu asked twice about one event: no second send");
    Expect(l.native == 1 && l.matched == 1 && l.forwarded == 0, "page first: no CDP copy");
  }
  {  // The menu first: one CDP copy, which OnKey then sees as Roar's own.
    KeyPressLedger l;
    Expect(l.MenuSaw(1, 'Q', 200.0, 200.0) == KeyPressLedger::Menu::kForward, "menu first: send it on");
    Expect(!l.PageGot(1, 'Q', 0, 200.01), "menu first: the CDP copy is not a new press");
    Expect(l.native == 0 && l.forwarded == 1, "menu first: one copy");
    Expect(l.MenuSaw(1, 'Q', 200.5, 200.5) == KeyPressLedger::Menu::kForward, "the next press is new again");
  }
  {  // Roar's own CDP copy coming back to the menu: kBack, never another copy.
    KeyPressLedger l;
    Expect(l.MenuSaw(1, 'Q', 250.0, 250.0) == KeyPressLedger::Menu::kForward, "copy: the menu had the press first");
    Expect(!l.PageGot(1, 'Q', 250.01, 250.01), "copy: OnKey sees Roar's own copy");
    Expect(l.MenuSaw(1, 'Q', 250.01, 250.02) == KeyPressLedger::Menu::kBack, "copy sent back to the menu: kBack");
    Expect(l.forwarded == 1 && l.native == 0, "copy: one CDP send, no new press");
    Expect(l.MenuSaw(1, 'Q', 250.05, 250.05) == KeyPressLedger::Menu::kForward, "a real repeat after it is still sent on");
    Expect(!l.PageGot(1, 'Q', 0, 250.06), "a copy without an NSEvent is still Roar's own");
    Expect(l.MenuSaw(1, 'Q', 250.08, 250.08) == KeyPressLedger::Menu::kForward, "and it can't swallow the next real press");
  }
  {  // Held down: repeats with their own timestamps, all back from the page out of order with noise between.
    KeyPressLedger l;
    for (double t : {300.0, 300.05, 300.1}) l.PageGot(1, 'Q', t, t);
    Expect(l.MenuSaw(1, 'Q', 300.05, 300.2) == KeyPressLedger::Menu::kBack &&
               l.MenuSaw(1, 'Q', 300.0, 300.2) == KeyPressLedger::Menu::kBack &&
               l.MenuSaw(1, 'Q', 300.1, 300.2) == KeyPressLedger::Menu::kBack,
           "each repeat pairs with its own event");
    Expect(l.forwarded == 0 && l.matched == 3, "repeats: no CDP copies");
  }
  {  // CEF gave OnKey no NSEvent: matched by time, still once each.
    KeyPressLedger l;
    l.PageGot(1, 'Q', 0, 400.1);
    Expect(l.MenuSaw(1, 'Q', 400.0, 400.2) == KeyPressLedger::Menu::kBack, "no NSEvent in OnKey: matched within half a second");
    Expect(l.MenuSaw(1, 'Q', 400.03, 400.25) == KeyPressLedger::Menu::kForward, "a second event can't reuse that press");
    l.PageGot(1, 'Q', 0, 500.0);
    Expect(l.MenuSaw(1, 'Q', 501.0, 501.0) == KeyPressLedger::Menu::kForward, "too late to be the same press");
  }
  {  // Presses keep to their tab and key; old ones are dropped.
    KeyPressLedger l;
    l.PageGot(1, 'Q', 600.0, 600.0);
    Expect(l.MenuSaw(2, 'Q', 600.0, 600.1) == KeyPressLedger::Menu::kForward, "another tab's press is its own");
    Expect(l.MenuSaw(1, 'H', 600.0, 600.1) == KeyPressLedger::Menu::kSeen, "one event is answered once, whatever asks");
    l.PageGot(1, 'M', 700.0, 700.0);
    Expect(l.MenuSaw(1, 'M', 700.0, 703.0) == KeyPressLedger::Menu::kForward, "a press older than 2 s is gone");
  }

  std::printf(failures ? "%d failure(s)\n" : "ok\n", failures);
  return failures ? 1 : 0;
}
