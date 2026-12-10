#!/bin/bash
# Hidden tabs' windows give their window-sized GPU buffers back, and a tab shown again draws; against a headless scratch Roar (needs a build).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/hidden_tab_buffers_test.mjs" "${ROAR_APP:-$root/build/src/Release/Roar.app}"
