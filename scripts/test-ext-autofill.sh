#!/bin/bash
# What a password manager needs from Roar: the current window in extension workers is the shown tab, extension
# shortcuts typed in the sidebar reach that tab, content scripts and an inline menu reach every frame. Headless scratch Roar.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/ext_autofill_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
