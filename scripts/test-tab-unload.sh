#!/bin/bash
# Hidden tabs past the unload time lose their page but stay in the sidebar; pinned, media and changed-form tabs stay loaded; against a headless scratch Roar (needs a build).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/tab_unload_test.mjs" "${ROAR_APP:-$root/build/src/Release/Roar.app}"
