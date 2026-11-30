#!/bin/bash
# scripts/windows-appcast.sh: rebuilds the committed Windows feed from its own values, leaves the feed
# alone when it already offers the same installer, and rewrites it for a new one. No network, no keys.
# The fixture is main's copy of the feed (kept for older installs); the live feed is on the gh-pages branch.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
fail=0; check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
feed="$root/appcast-windows-x64.xml"
attr() { sed -n "s/.* $1=\"\([^\"]*\)\".*/\1/p" "$feed"; }
tag="v$(attr sparkle:shortVersionString)" build="$(attr sparkle:version)" sig="$(attr sparkle:edSignature)" len="$(attr length)"
cd "$t"
dd if=/dev/null of=Roar-windows-x64-setup.exe bs=1 seek="$len" 2>/dev/null   # sparse, same length as the real one
bash "$root/scripts/windows-appcast.sh" "$tag" x64 "$build" Roar-windows-x64-setup.exe "$sig" roarbrowser/roar >/dev/null
check "rebuilds the committed feed (all but pubDate)" 'cmp -s <(grep -v "<pubDate>" appcast-windows-x64.xml) <(grep -v "<pubDate>" "$feed")'
cp appcast-windows-x64.xml before.xml; sleep 1
out="$(bash "$root/scripts/windows-appcast.sh" "$tag" x64 "$build" Roar-windows-x64-setup.exe "$sig" roarbrowser/roar)"
check "same installer again: feed untouched, pubDate too ($out)" 'cmp -s before.xml appcast-windows-x64.xml && [[ $out == *"left as is"* ]]'
bash "$root/scripts/windows-appcast.sh" "$tag" x64 "$build" Roar-windows-x64-setup.exe "other$sig" roarbrowser/roar >/dev/null
check "a rebuilt installer (new signature) rewrites the feed" 'grep -qF "sparkle:edSignature=\"other$sig\"" appcast-windows-x64.xml'
# windows.yml downloads the installer outside the gh-pages checkout and writes the feed inside it.
mkdir dl pages && mv Roar-windows-x64-setup.exe dl/
(cd pages && bash "$root/scripts/windows-appcast.sh" "$tag" x64 "$build" "$t/dl/Roar-windows-x64-setup.exe" "$sig" roarbrowser/roar >/dev/null)
check "installer from another folder: feed in the current one, bare name in the URL" 'cmp -s <(grep -v "<pubDate>" pages/appcast-windows-x64.xml) <(grep -v "<pubDate>" "$feed")'
check "the app and the workflow agree on the gh-pages feed" 'grep -qF "roarbrowser/roar/gh-pages/appcast-windows-\${ROAR_ARCH}.xml" "$root/src/win/CMakeLists.txt" && grep -qF "push -q origin HEAD:gh-pages" "$root/.github/workflows/windows.yml"'
exit $fail
