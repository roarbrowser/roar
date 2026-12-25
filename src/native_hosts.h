#pragma once
// Native messaging hosts (Mac): the engine looks for a host's manifest only in <data>/NativeMessagingHosts, while many
// desktop apps write theirs for Chrome alone. Sync() keeps copies of Chrome's manifests there, each limited to the
// extensions the caller allows. A copy starts with kMark; any other file in the folder belongs to the app that wrote it
// and is never touched, valid or not. Chrome's folders are only read.
// Free of CEF so tests/native_hosts_test.cc can check it standalone; the caller parses JSON.
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "atomic_write.h"

namespace roar::native_hosts {

namespace fs = std::filesystem;

inline constexpr char kMark[] = "{\"copied_by_roar\":true,";  // Chromium ignores keys it doesn't know.
inline constexpr size_t kMaxBytes = 64 << 10;

struct Manifest {
  std::string name, description, type, path;
  std::vector<std::string> origins;
};
using Parse = std::function<std::optional<Manifest>(const std::string& text)>;

struct Options {
  bool on = true;
  std::string own;                   // <data>/NativeMessagingHosts
  std::string engine;                // The engine's own system folder; a host there needs no copy.
  std::vector<std::string> sources;  // Chrome's folders; the first with a usable manifest for a host wins.
  Parse parse;
  std::function<bool(const std::string& id)> allow;  // May this extension connect through a copied manifest?
};

struct Host {
  std::string name, description;
  std::vector<std::string> ids;  // Every extension Chrome's manifest names.
};

struct Result {
  std::vector<Host> hosts;            // The usable manifests found in the sources, copied or not.
  std::set<std::string> ids;          // Extensions any manifest the engine can find lets connect.
  bool any = false;                   // Whether the engine can find a manifest at all.
  std::vector<std::string> skipped;   // "<file>: <why>"
};

// Chromium's NativeMessagingHostManifest::IsValidName.
inline bool ValidName(const std::string& n) {
  if (n.empty() || n.front() == '.' || n.back() == '.' || n.find("..") != std::string::npos) return false;
  return std::all_of(n.begin(), n.end(), [](char c) { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_'; });
}

// The id in "chrome-extension://<id>/", or "".
inline std::string OriginId(const std::string& origin) {
  static const std::string scheme = "chrome-extension://";
  if (origin.size() != scheme.size() + 33 || origin.compare(0, scheme.size(), scheme) != 0 || origin.back() != '/') return "";
  std::string id = origin.substr(scheme.size(), 32);
  return std::all_of(id.begin(), id.end(), [](char c) { return c >= 'a' && c <= 'p'; }) ? id : "";
}

inline std::string Quote(const std::string& s) {
  std::string out = "\"";
  for (unsigned char c : s) {
    char hex[8];
    if (c == '"' || c == '\\') out += '\\', out += static_cast<char>(c);
    else if (c < 0x20) std::snprintf(hex, sizeof hex, "\\u%04x", c), out += hex;
    else out += static_cast<char>(c);
  }
  return out + "\"";
}

inline std::string Render(const Manifest& m, const std::vector<std::string>& ids) {
  std::string out = std::string(kMark) + "\"name\":" + Quote(m.name) + ",\"description\":" + Quote(m.description) +
                    ",\"type\":\"stdio\",\"path\":" + Quote(m.path) + ",\"allowed_origins\":[";
  for (size_t i = 0; i < ids.size(); ++i) out += (i ? "," : "") + Quote("chrome-extension://" + ids[i] + "/");
  return out + "]}\n";
}

inline std::string ReadAll(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

// A regular file (not a link) that Sync wrote.
inline bool IsCopy(const std::string& path) {
  struct stat st;
  if (lstat(path.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return false;
  std::ifstream in(path, std::ios::binary);
  std::string head(sizeof kMark - 1, '\0');
  return in.read(head.data(), static_cast<std::streamsize>(head.size())) && head == kMark;
}

// Puts a new file in place without ever replacing one an app wrote meanwhile.
inline bool WriteNew(const std::string& path, const std::string& data) {
  std::string tmp = path + ".new-" + std::to_string(getpid());
  if (!AtomicWrite(tmp, data)) return false;
  bool ok = link(tmp.c_str(), path.c_str()) == 0;
  unlink(tmp.c_str());
  return ok;
}

// Reads one of Chrome's manifests; `why` says what is wrong when there is no result.
inline std::optional<Manifest> Load(const fs::path& file, const Parse& parse, std::vector<std::string>* ids, std::string* why) {
  auto no = [&](const char* w) { *why = w; return std::nullopt; };
  std::string host = file.stem().string();
  if (!ValidName(host)) return no("not a host name");
  struct stat st;
  if (stat(file.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return no("not a file");
  if (st.st_size > static_cast<off_t>(kMaxBytes)) return no("too large");
  if ((st.st_uid != 0 && st.st_uid != getuid()) || (st.st_mode & (S_IWGRP | S_IWOTH))) return no("others can change it");
  auto m = parse(ReadAll(file.string()));
  if (!m) return no("not valid JSON");
  if (m->name != host) return no("names another host");
  if (m->type != "stdio") return no("unknown type");
  if (m->description.empty()) return no("no description");
  if (m->path.empty() || m->path[0] != '/' || stat(m->path.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) return no("its program is missing");
  for (const auto& o : m->origins) {
    std::string id = OriginId(o);
    if (id.empty()) return no("a bad extension address");
    if (std::find(ids->begin(), ids->end(), id) == ids->end()) ids->push_back(id);
  }
  if (ids->empty()) return no("names no extension");
  return m;
}

inline std::vector<fs::path> JsonFiles(const std::string& dir) {
  std::vector<fs::path> out;
  std::error_code ec;
  for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec))
    if (it->path().extension() == ".json") out.push_back(it->path());
  std::sort(out.begin(), out.end());
  return out;
}

inline Result Sync(const Options& o) {
  Result r;
  std::map<std::string, std::string> want;  // Host -> the copy's text.
  std::set<std::string> seen;
  std::error_code ec;
  for (const auto& dir : o.sources)
    for (const auto& file : JsonFiles(dir)) {
      std::string host = file.stem().string(), why;
      if (seen.count(host)) continue;
      std::vector<std::string> ids, may;
      auto m = Load(file, o.parse, &ids, &why);
      if (!m) {
        r.skipped.push_back(file.string() + ": " + why);
        continue;
      }
      seen.insert(host);
      r.hosts.push_back({host, m->description, ids});
      if (!o.on || (!o.engine.empty() && fs::exists(fs::symlink_status(fs::path(o.engine) / (host + ".json"), ec)))) continue;
      for (const auto& id : ids)
        if (o.allow(id)) may.push_back(id);
      if (!may.empty()) want[host] = Render(*m, may);
    }
  for (const auto& file : JsonFiles(o.own))
    if (!want.count(file.stem().string()) && IsCopy(file.string())) unlink(file.c_str());
  if (!want.empty()) fs::create_directories(o.own, ec);
  for (const auto& [host, text] : want) {
    std::string path = o.own + "/" + host + ".json";
    struct stat st;
    if (lstat(path.c_str(), &st) != 0) WriteNew(path, text);
    else if (IsCopy(path) && ReadAll(path) != text) AtomicWrite(path, text);
  }
  for (const auto& dir : {o.own, o.engine})
    for (const auto& file : dir.empty() ? std::vector<fs::path>() : JsonFiles(dir)) {
      r.any = true;
      if (auto m = o.parse(ReadAll(file.string())))
        for (const auto& origin : m->origins)
          if (std::string id = OriginId(origin); !id.empty()) r.ids.insert(id);
    }
  return r;
}

}  // namespace roar::native_hosts
