#!/bin/bash
# Agents' new_page on Linux: a real tab whose screenshot returns, in the background too (needs a build on the patched CEF, Xvfb and node).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec xvfb-run -a -s '-screen 0 1280x800x24 -nolisten tcp' node "$root/tests/linux_new_page_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar}"
