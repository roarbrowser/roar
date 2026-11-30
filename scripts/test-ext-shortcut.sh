#!/usr/bin/env bash
# Compiles and runs tests/ext_shortcut_test.cc (no CEF needed). The live check is
# scripts/test-ext-autofill.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++17 -Wall -Isrc tests/ext_shortcut_test.cc -o "$out/t"
"$out/t"
