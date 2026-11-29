// The color a new space starts with (Controller::AddSpace and the browser imports), so its sidebar dot never shows
// the plain grey of the "Default" swatch: tests/space_color_test.cc, scripts/test-space-color.sh.
#pragma once

#include <algorithm>
#include <cctype>
#include <string>
#include <vector>

namespace roar {

// The sidebar's space swatches in order, without "Default" (COLORS in resources/ui/sidebar.html; the test keeps them equal).
inline const std::vector<std::string>& SpaceSwatches() {
  static const std::vector<std::string> k = {"#e5484d", "#f76b15", "#ffc53d", "#46a758",
                                             "#12a594", "#0090ff", "#8e4ec6", "#d6409f"};
  return k;
}

// The first swatch no space uses yet; once every swatch is taken, one by count so neighbours still differ.
inline std::string NewSpaceColor(const std::vector<std::string>& used) {
  auto lower = [](std::string s) {
    for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
  };
  const auto& sw = SpaceSwatches();
  for (const auto& c : sw)
    if (std::none_of(used.begin(), used.end(), [&](const std::string& u) { return lower(u) == c; })) return c;
  return sw[used.size() % sw.size()];
}

}  // namespace roar
