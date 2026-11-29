#!/bin/bash
# Settings > Spaces link rules as rows: text to rows and back, and the same routing (resources/ui/space-rules.js
# against src/space_rules.h). No CEF. With a build, also the Settings rows in a headless scratch Roar; an optional
# folder gets light and dark screenshots.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
node "$root/tests/space_rules_ui_test.mjs"
bin="${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
if [[ -x "$bin" ]]; then node "$root/tests/space_rules_settings_test.mjs" "$bin" "$@"; else echo "no build at $bin: skipped the Settings part"; fi
