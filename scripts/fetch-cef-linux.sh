#!/usr/bin/env bash
# Downloads the pinned CEF minimal distribution for Linux x86_64 into third_party/cef-linux.
# The Windows port takes the same stock CDN build (scripts/fetch-cef.ps1); a Mac builds its own
# codec CEF instead (scripts/cef-build.sh), so this is the only CEF fetch without a Mac sibling.
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
NAME='cef_binary_158.0.7+g8900448+chromium-158.0.8127.108_linux64_minimal'
SHA1='8254a68ce46a6eff19c76ad964dcab5f5d50b02d'
DEST="$ROOT/third_party"
[[ -d "$DEST/cef-linux" ]] && { echo "CEF already at $DEST/cef-linux"; exit 0; }
mkdir -p "$DEST"
curl -sfL --retry 5 --retry-all-errors -o "$DEST/cef-linux.tar.bz2" \
  "https://cef-builds.spotifycdn.com/${NAME//+/%2B}.tar.bz2"
if command -v sha1sum >/dev/null 2>&1; then
  echo "$SHA1  $DEST/cef-linux.tar.bz2" | sha1sum -c -
else
  echo "$SHA1  $DEST/cef-linux.tar.bz2" | shasum -a 1 -c -
fi
tar xjf "$DEST/cef-linux.tar.bz2" -C "$DEST"
mv "$DEST/$NAME" "$DEST/cef-linux"
rm "$DEST/cef-linux.tar.bz2"