// Standalone check for the Forget-this-site helpers: scripts/test-site-forget.sh
#include <cstdio>
#include <string>

#include "site_forget.h"

static int failures = 0;
static void Eq(const std::string& what, const std::string& got, const std::string& want) {
  if (got != want) ++failures, std::printf("FAIL %s\n  want '%s'\n  got  '%s'\n", what.c_str(), want.c_str(), got.c_str());
}
static void Is(const std::string& what, bool got, bool want) {
  if (got != want) ++failures, std::printf("FAIL %s: want %d\n", what.c_str(), want);
}

int main() {
  using namespace roar;
  Eq("plain", HostOfUrl("https://GitHub.com/x"), "github.com");
  Eq("port + userinfo", HostOfUrl("http://me:pw@a.b.example.org:8080/p?q#f"), "a.b.example.org");
  Eq("trailing dot", HostOfUrl("https://example.com./"), "example.com");
  Eq("no path", HostOfUrl("https://example.com"), "example.com");
  Eq("query right after host", HostOfUrl("https://example.com?x=1"), "example.com");
  Eq("ipv6", HostOfUrl("http://[::1]:3000/"), "[::1]");
  Eq("not http", HostOfUrl("roar://ui/history.html"), "");
  Eq("file", HostOfUrl("file:///Users/x"), "");

  Eq("site of subdomain", SiteOf("gist.github.com"), "github.com");
  Eq("site of site", SiteOf("github.com"), "github.com");
  Eq("co.uk", SiteOf("www.bbc.co.uk"), "bbc.co.uk");
  Eq("bare co.uk site", SiteOf("bbc.co.uk"), "bbc.co.uk");
  Eq("com.au", SiteOf("shop.example.com.au"), "example.com.au");
  Eq("ne.jp", SiteOf("a.b.example.ne.jp"), "example.ne.jp");
  Eq("two-letter tld, ordinary sld", SiteOf("www.example.de"), "example.de");
  Eq("ip", SiteOf("192.168.20.14"), "192.168.20.14");
  Eq("localhost", SiteOf("localhost"), "localhost");
  Eq("cookie dot + case", SiteOf(".Accounts.Google.com"), "google.com");
  Eq("ipv6 site", SiteOf("[::1]"), "[::1]");

  Is("site itself", OnSite("github.com", "github.com"), true);
  Is("subdomain", OnSite("api.github.com", "github.com"), true);
  Is("cookie domain", OnSite(".github.com", "github.com"), true);
  Is("lookalike suffix", OnSite("notgithub.com", "github.com"), false);
  Is("other site", OnSite("github.io", "github.com"), false);
  Is("parent of site", OnSite("co.uk", "bbc.co.uk"), false);
  Is("empty site", OnSite("github.com", ""), false);
  Is("url on site", UrlOnSite("https://gist.github.com/a", "github.com"), true);
  Is("url off site", UrlOnSite("https://example.com/?u=github.com", "github.com"), false);

  Eq("origin", OriginOfUrl("https://Gist.GitHub.com/a?b"), "https://gist.github.com");
  Eq("origin port", OriginOfUrl("http://me@a.test:8080/x"), "http://a.test:8080");
  Eq("origin default port", OriginOfUrl("https://a.test:443/"), "https://a.test");
  Eq("origin ipv6 port", OriginOfUrl("http://[::1]:3000/"), "http://[::1]:3000");
  Eq("origin ipv6", OriginOfUrl("http://[::1]/"), "http://[::1]");
  Eq("origin not http", OriginOfUrl("roar://ui/x"), "");
  auto [s0, u0] = KeyParts("https://a.com/x");
  Is("space 0 key", s0 == 0 && u0 == "https://a.com/x", true);
  auto [s3, u3] = KeyParts("3\thttps://a.com/x");
  Is("space 3 key", s3 == 3 && u3 == "https://a.com/x", true);
  auto [sx, ux] = KeyParts("data:text/plain,a\tb");
  Is("tab inside a space-0 URL", sx == 0 && ux == "data:text/plain,a\tb", true);

  std::printf(failures ? "%d failed\n" : "all passed\n", failures);
  return failures ? 1 : 0;
}
