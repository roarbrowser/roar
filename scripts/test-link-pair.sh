#!/usr/bin/env bash
# Two links side by side: the menu label on its own, then clicks and menus in a headless scratch Roar (needs a build).
# Usage: scripts/test-link-pair.sh [shots dir]
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++20 -Wall -I"$root/src" "$root/tests/link_pair_test.cc" -o "$out/t"
"$out/t"
node "$root/tests/link_pair_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}" "$@"
