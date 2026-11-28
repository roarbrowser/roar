#!/usr/bin/env bash
# Compiles and runs tests/key_passthrough_test.cc (no CEF needed). The live check of the keys in a
# scratch Roar is scripts/test-key-passthrough-live.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++17 -Wall -Isrc tests/key_passthrough_test.cc -o "$out/t"
"$out/t"
