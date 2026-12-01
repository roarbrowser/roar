#!/usr/bin/env bash
# Compiles and runs tests/backdrop_test.mm (no CEF needed): window preview backdrops must not leak.
# Needs a logged-in GUI session; it opens two invisible windows behind everything and takes no focus.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
c++ -std=c++17 -Wall -fno-objc-arc -Isrc tests/backdrop_test.mm -framework Cocoa -o "$out/t"
# A 1712x1472 JPEG, about one tab window, drawn by sips from a solid color.
python3 - "$out/shot.ppm" <<'PY'
import sys
w, h = 1712, 1472
with open(sys.argv[1], "wb") as f:
    f.write(b"P6 %d %d 255\n" % (w, h))
    row = bytes([40, 90, 160]) * w
    f.write(row * h)
PY
sips -s format jpeg "$out/shot.ppm" --out "$out/shot.jpg" >/dev/null
"$out/t" "$out/shot.jpg"
