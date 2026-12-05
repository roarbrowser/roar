#!/bin/bash
# Compiles and runs tests/site_forget_test.cc (no CEF needed).
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++20 -Wall -Isrc tests/site_forget_test.cc -o "$out/t"
"$out/t"
