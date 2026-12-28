// Is an agent's pid alive? Roar runs on the host while its MCP server can run
// inside a container with its own pid namespace (the eoao box, card t_d02c7580):
// the pid such a server reports is its own, so kill(2) on it says ESRCH here every
// second and Roar dropped its token, its tabs and its cards. Every process's
// NSpid line lists its pid at each namespace level, innermost last, so a foreign
// pid resolves to a live host process through /proc. No CEF, so
// tests/pid_alive_test.cc runs alone.
// Not for Windows, which has neither kill(2) nor /proc: PidGone (controller.cc) uses OpenProcess there.
#pragma once

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <csignal>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>
#include <vector>

namespace roar {

// True when `pid` names a live process in this namespace (or is not one to check).
inline bool PidHere(int pid) {
  if (pid <= 1) return false;
  return kill(pid, 0) == 0 || errno == EPERM;  // EPERM: it exists, it is just not ours.
}

// Every process under `proc` (a /proc directory) whose NSpid names more than one
// namespace, mapped from its innermost pid to its pid in Roar's own namespace.
inline std::map<int, int> NestedPids(const std::string& proc = "/proc") {
  std::map<int, int> out;
  namespace fs = std::filesystem;
  std::error_code ec;
  for (const auto& entry : fs::directory_iterator(proc, ec)) {
    const std::string name = entry.path().filename().string();
    if (name.empty() || !std::all_of(name.begin(), name.end(), [](unsigned char c) { return std::isdigit(c) != 0; }))
      continue;  // Numeric pids only.
    int host = std::atoi(name.c_str());
    std::ifstream in(entry.path() / "status");
    if (!in) continue;
    std::string line;
    while (std::getline(in, line)) {
      if (line.compare(0, 6, "NSpid:") != 0) continue;
      // "NSpid:\t3216595\t199": more than one field means a nested namespace, and
      // the last field is the pid as its own namespace sees it.
      std::vector<int> pids;
      size_t at = 6;
      while (at <= line.size()) {
        size_t end = line.find_first_of(" \t", at);
        if (end == std::string::npos) end = line.size();
        std::string field = line.substr(at, end - at);
        if (!field.empty() && std::all_of(field.begin(), field.end(),
                                          [](unsigned char c) { return std::isdigit(c) != 0; }))
          pids.push_back(std::atoi(field.c_str()));
        if (end >= line.size()) break;
        at = end + 1;
      }
      if (pids.size() > 1) out[pids.back()] = host;
      break;
    }
  }
  return out;
}

// True when `pid` is alive: in this namespace, or as the innermost pid of a process
// in a nested one. Resolutions are remembered, so the /proc scan runs once per
// foreign pid and not once a second; a pid that dies is forgotten and can resolve
// again if another process takes it. `proc` is a parameter so a test can point it
// at a fixture. macOS has no /proc, so a container there still looks dead.
inline bool PidAlive(int pid, const std::string& proc = "/proc") {
  if (PidHere(pid)) return true;
  static std::map<int, int> resolved;
  auto known = resolved.find(pid);
  if (known == resolved.end()) {
    auto nested = NestedPids(proc);
    known = nested.find(pid);
    if (known == nested.end()) return false;
    resolved.emplace(pid, known->second);
    return true;
  }
  if (PidHere(known->second)) return true;
  resolved.erase(known);
  return false;
}

}  // namespace roar
