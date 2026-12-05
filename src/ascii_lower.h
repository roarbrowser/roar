// roar::Lower, the one ASCII lowercase helper. Inline in a header of its own so link_clean and the
// standalone site_forget.h share one definition (two definitions broke MSVC with LNK2005).
#pragma once

#include <algorithm>
#include <cctype>
#include <string>

namespace roar {

inline std::string Lower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

}  // namespace roar
