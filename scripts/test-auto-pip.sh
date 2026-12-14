#!/bin/bash
# Automatic picture in picture when the person switches tabs, against a headless scratch Roar (needs a build, ffmpeg).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/auto_pip_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
