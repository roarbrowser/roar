#!/bin/bash
# Where agents browse, enforced both ways (With you = the person's session, In the background = the hidden Roar), against headless scratch Roars (needs a build).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/agent_screen_mode_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
