// NewSpaceColor (src/space_color.h): scripts/test-space-color.sh.
#include "space_color.h"

#include <cstdio>
#include <fstream>
#include <sstream>

int main() {
  int fail = 0;
  auto check = [&](bool ok, const char* what) { if (!ok) fail++; std::printf("%s %s\n", ok ? "ok  " : "FAIL", what); };
  using roar::NewSpaceColor;
  using roar::SpaceSwatches;
  const auto& sw = SpaceSwatches();
  check(NewSpaceColor({}) == sw[0], "no spaces: the first swatch");
  check(NewSpaceColor({""}) == sw[0], "a Default (empty) space takes no swatch");
  check(NewSpaceColor({"#12a594", "#e5484d"}) == sw[1], "skips swatches in use");
  check(NewSpaceColor({"#E5484D"}) == sw[1], "case does not matter");
  check(NewSpaceColor({"#123456"}) == sw[0], "a color off the palette takes no swatch");
  std::vector<std::string> all(sw.begin(), sw.end());
  check(NewSpaceColor(all) == sw[0], "all taken: one by count");
  all.push_back("#e5484d");
  check(NewSpaceColor(all) == sw[1], "all taken, one more: the next by count");

  // The sidebar's and Settings' swatches must be the same list, after their leading "" (Default).
  std::ifstream f("resources/ui/sidebar.html");
  std::stringstream ss;
  ss << f.rdbuf();
  const std::string html = ss.str();
  std::string list = "[''";
  for (const auto& c : sw) list += ", '" + c + "'";
  list += "];";
  check(html.find("const COLORS = " + list) != std::string::npos, "sidebar COLORS match SpaceSwatches");
  std::ifstream g("resources/ui/settings.html");
  std::stringstream gs;
  gs << g.rdbuf();
  check(gs.str().find("const SP_COLORS = " + list) != std::string::npos, "Settings SP_COLORS match SpaceSwatches");
  return fail ? 1 : 0;
}
