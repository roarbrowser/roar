#!/bin/bash
# A closed tab, a rebuilt menu and a removed space give back what they held (panels, frames, windows, search links,
# the space's profile); against a headless scratch Roar (needs a build).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/leaks_test.mjs" "${ROAR_APP:-$root/build/src/Release/Roar.app}"
