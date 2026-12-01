#!/bin/bash
# roar-mcp calls leave no pipe fds behind in Roar, and new tabs plus a ⌘R storm still work under a low fd limit, against a headless scratch Roar (needs a build).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/runtool_fd_leak_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
