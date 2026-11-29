#!/bin/bash
# Picture in picture on any page with a video and the two-step full screen, against a headless scratch Roar
# (needs a build). WINDOWED=1 also checks native full screen, which needs an unlocked screen.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/pip_fullscreen_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
