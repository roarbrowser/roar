#!/usr/bin/env bash
# Puts the pinned CEF minimal distribution for Linux x86_64 into third_party/cef-linux: the stock CDN build, or, with
# ROAR_CEF_LINUX_ARCHIVE=<archive>, the patched one scripts/build-cef-linux.sh packs (checked against the SHA256SUMS
# beside it), which replaces what is there. Agents' new_page works only on the patched one (docs/linux-port.md).
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
NAME='cef_binary_158.0.7+g8900448+chromium-158.0.8127.108_linux64_minimal'
SHA1='8254a68ce46a6eff19c76ad964dcab5f5d50b02d'
DEST="$ROOT/third_party"
if [[ -n "${ROAR_CEF_LINUX_ARCHIVE:-}" ]]; then
  FILE=$(basename "$ROAR_CEF_LINUX_ARCHIVE")
  [[ "$FILE" == "${NAME}_patched.tar.bz2" ]] || { echo "$FILE is not the pinned $NAME" >&2; exit 1; }
  (cd "$(dirname "$ROAR_CEF_LINUX_ARCHIVE")" && grep -F "  $FILE" SHA256SUMS | sha256sum -c -)
  mkdir -p "$DEST"
  WORK=$(mktemp -d "$DEST/cef-linux.XXXXXX"); trap 'rm -rf "$WORK"' EXIT
  tar xjf "$ROAR_CEF_LINUX_ARCHIVE" -C "$WORK"
  rm -rf "$DEST/cef-linux"
  mv "$WORK/$NAME" "$DEST/cef-linux"
  echo "patched CEF at $DEST/cef-linux"
  exit 0
fi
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
