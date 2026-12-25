#!/usr/bin/env bash
# Roar has no password manager or autofill of its own: tests/fill_gone_test.mjs on headless scratch Roars.
# OLD=<an older Roar binary> also checks an upgrade with saved entries, and going back.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
exec node "$root/tests/fill_gone_test.mjs" "${ROAR_BIN:-$root/build/src/Release/Roar.app/Contents/MacOS/Roar}"
