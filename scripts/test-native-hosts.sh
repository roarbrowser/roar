#!/usr/bin/env bash
# Native messaging hosts written for Chrome: the copying (tests/native_hosts_test.cc, no CEF needed), then the engine,
# the setting and agents against a headless scratch Roar with a made-up host, extension and home folder.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++20 -Wall -Wextra -Isrc tests/native_hosts_test.cc -o "$out/t"
"$out/t"
node tests/native_hosts_live_test.mjs "${ROAR_BIN:-$PWD/build/src/Release/Roar.app/Contents/MacOS/Roar}"
node tests/mcp_extension_frame_test.mjs
