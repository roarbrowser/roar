#!/bin/bash
# Settings > Spaces rows and new-space colors: the color unit test (no CEF), then with a build the Settings rows in a
# headless scratch Roar; an optional folder gets light and dark screenshots.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
bash "$root/scripts/test-space-color.sh"
bin="${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
if [[ -x "$bin" ]]; then node "$root/tests/space_settings_test.mjs" "$bin" "$@"; else echo "no build at $bin: skipped the Settings part"; fi
