#!/usr/bin/env bash
# Pid liveness across namespaces: compiles and runs tests/pid_alive_test.cc (no CEF needed).
# The container case it covers is the eoao box, where Roar runs on the host and its MCP
# server inside the hermit container (card t_d02c7580).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++17 -Wall -Wextra -I"$root/src" "$root/tests/pid_alive_test.cc" -o "$out/t"
"$out/t"