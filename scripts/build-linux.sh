#!/usr/bin/env bash
# Configures and builds Roar on Linux into build/src/Roar (no app bundle: CEF's Linux layout,
# like cefsimple). The Linux counterpart of scripts/build.sh; it needs cmake, ninja, g++,
# libx11-dev, libssl-dev and libsqlite3-dev, and node only for the roar-mcp wrapper.
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
BUILD="${ROAR_BUILD_DIR:-$ROOT/build}"
"$ROOT/scripts/fetch-cef-linux.sh"
cmake -S "$ROOT" -B "$BUILD" -G Ninja -DCMAKE_BUILD_TYPE=Release -DROAR_RELEASE="${ROAR_RELEASE:-OFF}"
cmake --build "$BUILD" --target roar
# Roar's resources beside the executable (platform::ResourcePath is the exe dir), and the
# roar-mcp wrapper so the sidebar's "Add to Claude" finds the MCP server: node over the repo's
# mcp/roar-mcp.mjs, with chrome-devtools-mcp from mcp/node_modules (bun install --production).
EXE=$(find "$BUILD" -type f -name Roar -perm -u+x | head -1)
[[ -n "$EXE" ]] || { echo "build-linux.sh: no Roar executable under $BUILD" >&2; exit 1; }
RES=$(dirname "$EXE")
[[ -d "$RES/ui" ]] || cp -R "$ROOT/resources/ui" "$RES/ui"
if command -v node >/dev/null; then
  printf '#!/bin/sh\nexec node "%s/mcp/roar-mcp.mjs" "$@"\n' "$ROOT" > "$RES/roar-mcp"
  chmod +x "$RES/roar-mcp"
fi
echo "built: $EXE"