// Forget a site: which hosts, URLs, cookies and history keys belong to a site (a registrable domain and every
// subdomain of it). Pure string work, no CEF, so scripts/test-site-forget.sh can check it standalone.
#pragma once

#include <algorithm>
#include <cctype>
#include <string>
#include <utility>

namespace roar {

inline std::string Lower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
  return s;
}

// The host of an http(s) URL, lowercased, without userinfo, port or a trailing dot; "" for anything else.
inline std::string HostOfUrl(const std::string& url) {
  std::string u = Lower(url);
  size_t start;
  if (u.rfind("https://", 0) == 0) start = 8;
  else if (u.rfind("http://", 0) == 0) start = 7;
  else return "";
  size_t end = u.find_first_of("/?#", start);
  std::string auth = u.substr(start, end == std::string::npos ? std::string::npos : end - start);
  if (size_t at = auth.rfind('@'); at != std::string::npos) auth = auth.substr(at + 1);
  if (!auth.empty() && auth[0] == '[') {  // IPv6 literal: keep the brackets, drop the port.
    size_t close = auth.find(']');
    return close == std::string::npos ? "" : auth.substr(0, close + 1);
  }
  if (size_t colon = auth.find(':'); colon != std::string::npos) auth = auth.substr(0, colon);
  while (!auth.empty() && auth.back() == '.') auth.pop_back();
  return auth;
}

// The site a host belongs to: its registrable domain. Without the public suffix list this guesses the
// two-label country suffixes (co.uk, com.au, ne.jp...), as uBOL's site toggle does (action_watch.cc);
// IP addresses, IPv6 literals and single-label hosts (localhost) are their own site.
inline std::string SiteOf(const std::string& host_in) {
  std::string host = Lower(host_in);
  while (!host.empty() && host.back() == '.') host.pop_back();
  while (!host.empty() && host.front() == '.') host.erase(0, 1);
  if (host.empty() || host[0] == '[' || host.find_first_not_of("0123456789.") == std::string::npos) return host;
  size_t last = host.rfind('.');
  if (last == std::string::npos) return host;
  size_t second = last == 0 ? std::string::npos : host.rfind('.', last - 1);
  if (second == std::string::npos) return host;
  std::string sld = host.substr(second + 1, last - second - 1), tld = host.substr(last + 1);
  static const char* kSecond[] = {"co", "com", "net", "org", "gov", "edu", "ac", "ne", "or"};
  bool two = tld.size() == 2 && std::any_of(std::begin(kSecond), std::end(kSecond), [&](const char* s) { return sld == s; });
  if (!two) return host.substr(second + 1);
  size_t third = second == 0 ? std::string::npos : host.rfind('.', second - 1);
  return third == std::string::npos ? host : host.substr(third + 1);
}

// Whether host is the site or one of its subdomains. A cookie domain's leading dot is ignored.
inline bool OnSite(const std::string& host_in, const std::string& site) {
  if (site.empty()) return false;
  std::string host = Lower(host_in);
  if (!host.empty() && host[0] == '.') host.erase(0, 1);
  return host == site || (host.size() > site.size() && host.ends_with("." + site));
}

// The origin of an http(s) URL as Chromium keys storage: scheme://host[:port], lowercased; "" for anything else.
inline std::string OriginOfUrl(const std::string& url) {
  std::string host = HostOfUrl(url);
  if (host.empty()) return "";
  std::string u = Lower(url);
  size_t start = u.find("://") + 3, end = u.find_first_of("/?#", start);
  std::string auth = u.substr(start, end == std::string::npos ? std::string::npos : end - start);
  if (size_t at = auth.rfind('@'); at != std::string::npos) auth = auth.substr(at + 1);
  std::string scheme = u.substr(0, start - 3);
  // What follows the host: ":<port>" or nothing (an IPv6 literal keeps its colons inside the brackets).
  size_t host_end = auth[0] == '[' ? auth.find(']') + 1 : auth.find(':');
  std::string p = host_end == std::string::npos || host_end >= auth.size() ? "" : auth.substr(host_end);
  if ((scheme == "https" && p == ":443") || (scheme == "http" && p == ":80")) p.clear();
  return scheme + "://" + host + p;
}

inline bool UrlOnSite(const std::string& url, const std::string& site) { return OnSite(HostOfUrl(url), site); }

// A history or page-text key (SpaceKey): {space, url}. Only "<digits>\t<url>" carries a space; anything
// else is a space-0 URL, as State's own SplitKey reads it.
inline std::pair<int, std::string> KeyParts(const std::string& key) {
  size_t tab = key.find('\t');
  if (tab == std::string::npos || tab == 0 || key.find_first_not_of("0123456789") != tab) return {0, key};
  return {std::atoi(key.c_str()), key.substr(tab + 1)};
}

}  // namespace roar
