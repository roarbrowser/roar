#!/bin/bash
# roar-mcp ends when its agent is gone though stdin stays open, and stops its chrome-devtools-mcp while idle until the next call, against a headless scratch Roar (needs a build). --compiled tests the app's roar-mcp.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/agent_bridge_end_test.mjs" "${ROAR_APP:-$root/build/src/Release/Roar.app}" "$@"
