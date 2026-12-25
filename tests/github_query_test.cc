// The GitHub search query (src/github_query.h): scripts/test-github-query.sh.
#include "github_query.h"

#include <cstdio>
#include <fstream>
#include <sstream>

#include "settings.h"

int failures = 0;
void Eq(const std::string& got, const std::string& want, const char* what) {
  if (got != want) ++failures, std::printf("FAIL %s: got '%s', want '%s'\n", what, got.c_str(), want.c_str());
}

int main() {
  using namespace roar;
  const std::time_t day = 86400;
  const std::time_t dec24 = 1798070400;  // 2026-12-24 00:00:00 UTC
  const std::time_t mar1_24 = 1709251200, mar1_26 = 1772323200, mar1_00 = 951868800;  // 1 March 2024, 2026 and 2000
  const std::string def = Settings{}.github_query, base = "is:open is:pr author:@me archived:false updated:>=";
  auto r = [](const std::string& q, std::time_t t) { return ResolveGitHubQuery(q, t); };

  Eq(def, base + "@today-60d", "default");
  Eq(r(def, dec24), base + "2026-10-25", "default resolved");
  Eq(r(def, dec24 + day - 1), base + "2026-10-25", "last second of the UTC day");
  Eq(r(def, dec24 + day), base + "2026-10-26", "next UTC day");
  Eq(r("updated:@today", dec24), "updated:2026-12-24", "today");
  Eq(r("updated:@today-0d", dec24), "updated:2026-12-24", "zero days");
  // Month, year and leap day edges.
  Eq(r("updated:>@today-24d", dec24), "updated:>2026-11-30", "month edge");
  Eq(r("updated:>@today-1d", 1798761600), "updated:>2026-12-31", "year edge");
  Eq(r("updated:>@today-365d", dec24), "updated:>2025-12-24", "a year back");
  Eq(r("updated:>@today-1d", mar1_24), "updated:>2024-02-29", "leap year");
  Eq(r("updated:>@today-1d", mar1_26), "updated:>2026-02-28", "plain year");
  Eq(r("updated:>@today-1d", mar1_00), "updated:>2000-02-29", "leap century");
  Eq(r("updated:>@today-366d", mar1_24), "updated:>2023-03-01", "over a leap day");
  Eq(r("updated:>@today-99999999999999999999d", dec24), "updated:>1970-01-01", "huge count");
  // Every place a date can stand.
  Eq(r("created:<@today-7d closed:<=@today -merged:@today-1d", dec24),
     "created:<2026-12-17 closed:<=2026-12-24 -merged:2026-12-23", "qualifiers");
  Eq(r("Updated:@today-30d..@today", dec24), "Updated:2026-11-24..2026-12-24", "range");
  Eq(r("updated:2026-01-01..@today-1d updated:@today-1d..*", dec24), "updated:2026-01-01..2026-12-23 updated:2026-12-23..*", "half ranges");
  Eq(r("(updated:>@today-1d OR is:draft)", dec24), "(updated:>2026-12-23 OR is:draft)", "parentheses");
  // Left alone.
  for (const char* q : {"", "  is:pr   author:@me ", "@today", "@today-60d", "author:@today", "me@today-60d", "updated:>=2026-10-25",
                        "updated:>=@today-60", "updated:>=@today-d", "updated:>=@today-60days", "updated:>=@today-6xd", "updated:>=@todays",
                        "updated:>=@today+5d", "updated:", "updated:>", "updated:>=", "-", ":", "updated:\">=@today-60d\"",
                        "\"updated:>=@today-60d\"", "\"due updated:>=@today-60d soon\" is:pr", "\"a \\\" updated:>=@today-60d\"",
                        "\"never closed updated:>=@today-60d"})
    Eq(r(q, dec24), q, "unchanged");
  Eq(r("\"updated:@today\" updated:@today", dec24), "\"updated:@today\" updated:2026-12-24", "after a quote");

  Eq(MoveGitHubDefault("is:open is:pr author:@me", def), def, "first default moves");
  Eq(MoveGitHubDefault("is:open is:pr author:@me archived:false", def), def, "second default moves");
  for (const std::string& q : {def, std::string(), std::string("is:open is:pr author:@me archived:false label:bug"),
                              std::string("is:open is:pr review-requested:@me")})
    Eq(MoveGitHubDefault(q, def), q, "own query stays");

  // Reset and an emptied box in the pages use the same default.
  for (const char* page : {"resources/ui/settings.html", "resources/ui/sidebar.html"}) {
    std::ifstream f(page);
    std::stringstream text;
    text << f.rdbuf();
    if (text.str().find("const GH_DEFAULT = '" + def + "';") == std::string::npos) ++failures, std::printf("FAIL %s has another default\n", page);
  }
  if (failures) std::printf("%d failure(s)\n", failures);
  else std::printf("ok\n");
  return failures ? 1 : 0;
}
