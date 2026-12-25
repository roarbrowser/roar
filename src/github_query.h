// The sidebar's GitHub search (Settings::github_query). GitHub's search API knows no relative dates, so Roar turns
// @today and @today-60d into real dates at every search: tests/github_query_test.cc, scripts/test-github-query.sh.
#pragma once

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <ctime>
#include <string>

namespace roar {

// "YYYY-MM-DD" for a count of days since 1970-01-01 (proleptic Gregorian calendar, no time zone).
inline std::string IsoDay(long long days) {
  long long z = days + 719468;  // Days since 0000-03-01, so a leap day ends its year.
  long long era = z / 146097, doe = z % 146097;
  long long yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  long long doy = doe - (365 * yoe + yoe / 4 - yoe / 100), mp = (5 * doy + 2) / 153;
  int d = static_cast<int>(doy - (153 * mp + 2) / 5 + 1), m = static_cast<int>(mp < 10 ? mp + 3 : mp - 9);
  int y = static_cast<int>(yoe + era * 400 + (m <= 2));
  char out[32];
  std::snprintf(out, sizeof out, "%04d-%02d-%02d", y, m, d);
  return out;
}

// "@today" or "@today-<n>d" as a UTC date; anything else comes back as it is. Stops at 1970-01-01.
inline std::string ResolveToday(const std::string& value, std::time_t now) {
  const std::string today = "@today";
  if (value.compare(0, today.size(), today) != 0) return value;
  long long back = 0;
  if (value.size() > today.size()) {
    if (value.size() < today.size() + 3 || value[today.size()] != '-' || value.back() != 'd') return value;
    for (size_t i = today.size() + 1; i + 1 < value.size(); ++i) {
      if (value[i] < '0' || value[i] > '9') return value;
      back = std::min(back * 10 + (value[i] - '0'), 1000000LL);
    }
  }
  return IsoDay(std::max(static_cast<long long>(now) / 86400 - back, 0LL));
}

// The query to send to GitHub: @today in a date qualifier (updated:>=@today-60d, created:@today-30d..@today) becomes
// the UTC date. Quoted text and every other word stay as written.
inline std::string ResolveGitHubQuery(const std::string& query, std::time_t now) {
  auto word = [now](const std::string& w) {
    size_t colon = w.find(':');
    if (colon == std::string::npos || w.find('"') != std::string::npos) return w;
    std::string key = w.substr(w[0] == '-' ? 1 : 0, colon - (w[0] == '-' ? 1 : 0));
    for (auto& c : key) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    if (key != "updated" && key != "created" && key != "closed" && key != "merged") return w;
    size_t start = colon + 1;
    if (start < w.size() && (w[start] == '<' || w[start] == '>')) start += start + 1 < w.size() && w[start + 1] == '=' ? 2 : 1;
    std::string value = w.substr(start);
    size_t dots = value.find("..");
    std::string out = w.substr(0, start) + ResolveToday(value.substr(0, dots), now);
    if (dots != std::string::npos) out += ".." + ResolveToday(value.substr(dots + 2), now);
    return out;
  };
  std::string out, w;
  bool quoted = false;
  for (size_t i = 0; i < query.size(); ++i) {
    char c = query[i];
    if (quoted && c == '\\' && i + 1 < query.size()) {
      w += c, w += query[++i];
      continue;
    }
    if (c == '"') quoted = !quoted;
    if (!quoted && (std::isspace(static_cast<unsigned char>(c)) || c == '(' || c == ')')) {
      out += word(w) + c;
      w.clear();
    } else {
      w += c;
    }
  }
  return out + word(w);
}

// A saved query that is an earlier default moves to `now_default`; one somebody wrote stays. State::Load runs it once
// (Settings::github_recent), so typing an earlier default back in afterwards is a choice.
inline std::string MoveGitHubDefault(const std::string& saved, const std::string& now_default) {
  return saved == "is:open is:pr author:@me" || saved == "is:open is:pr author:@me archived:false" ? now_default : saved;
}

}  // namespace roar
