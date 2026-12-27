// Standalone check for src/pid_alive.h (no CEF): an agent whose MCP server runs in a
// container reports a pid from its own namespace, so kill(2) on it says ESRCH here
// while it lives. NSpid resolution, and forgetting a pid that died.
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <sys/wait.h>
#include <unistd.h>

#include "pid_alive.h"

namespace fs = std::filesystem;
using namespace roar;

static int failures = 0;
static void Check(bool ok, const std::string& what) {
  if (!ok) ++failures;
  std::printf("%s %s\n", ok ? "ok  " : "FAIL", what.c_str());
}

// Writes <proc>/<pid>/status with the given NSpid line.
static void WriteStatus(const fs::path& proc, int pid, const std::string& nspid) {
  fs::create_directories(proc / std::to_string(pid));
  std::ofstream out(proc / std::to_string(pid) / "status");
  out << "Name:\tprobe\nState:\tS (sleeping)\nTgid:\t" << pid << "\nPid:\t" << pid << "\n"
      << "NSpid:\t" << nspid << "\n";
}

int main() {
  fs::path proc = fs::temp_directory_path() / "roar-pid-alive-test";
  fs::remove_all(proc);
  fs::create_directories(proc);

  // Parsing: the box's own topology (host 3216595, container 199), a host-only
  // process, a directory that is not a pid, and a process with no status file.
  WriteStatus(proc, 3216595, "3216595\t199");
  WriteStatus(proc, 4242, "4242");
  fs::create_directories(proc / "self");
  fs::create_directories(proc / "99999");
  auto nested = NestedPids(proc.string());
  Check(nested.count(199) == 1 && nested[199] == 3216595, "resolves a container pid to its host pid");
  Check(nested.count(4242) == 0, "a host-only pid is not a nested pid");
  Check(nested.size() == 1, "skips non-pid directories and processes without a status");

  // Liveness of a pid in this namespace, and of a pid that is nobody.
  Check(PidHere(static_cast<int>(getpid())), "our own pid is here");
  Check(!PidHere(1) && !PidHere(0), "pid 1 and 0 are not an agent to check");
  Check(!PidAlive(1, proc.string()), "pid 1 stays dead to Roar");

  // The bug: a container pid kill(2) cannot see, resolved through the fixture.
  int child = fork();
  Check(child > 0, "forked a child to kill");
  if (child == 0) { _exit(0); }
  WriteStatus(proc, child, std::to_string(child) + "\t777");
  Check(PidAlive(777, proc.string()), "a live container pid is alive");
  Check(PidAlive(777, proc.string()), "and stays alive on the next poll");
  kill(child, SIGKILL);
  waitpid(child, nullptr, 0);
  Check(!PidAlive(777, proc.string()), "forgotten once the process it resolved to is gone");

  fs::remove_all(proc);
  std::printf("%s\n", failures ? "FAILURES" : "all ok");
  return failures ? 1 : 0;
}