#!/usr/bin/env bash
# Downloads the pinned CEF minimal distribution into third_party/cef.
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
NAME='cef_binary_158.0.7+g8900448+chromium-158.0.8127.108_macosarm64_minimal'
SHA1='065a3f6ef3b792f634a000043e66904435a40b9f'
DEST="$ROOT/third_party"
[[ -d "$DEST/cef" ]] && { echo "CEF already at $DEST/cef"; exit 0; }
mkdir -p "$DEST"
curl -sfL -o "$DEST/cef.tar.bz2" "https://cef-builds.spotifycdn.com/${NAME//+/%2B}.tar.bz2"
echo "$SHA1  $DEST/cef.tar.bz2" | shasum -c -
tar xjf "$DEST/cef.tar.bz2" -C "$DEST"
mv "$DEST/$NAME" "$DEST/cef"
rm "$DEST/cef.tar.bz2"
