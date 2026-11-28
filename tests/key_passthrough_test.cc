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

  std::printf(failures ? "%d failure(s)\n" : "ok\n", failures);
  return failures ? 1 : 0;
}
