#!/usr/bin/env bash
# Builds the pinned CEF for Linux x86_64 from source with the Roar patches agents' new_page needs, and packs it as an
# archive scripts/fetch-cef-linux.sh installs (ROAR_CEF_LINUX_ARCHIVE). Stock CEF announces a new CDP target as type
# "other" and opens it outside Roar's tabs, so new_page fails there. Run on Linux: about 3 hours with 10 jobs, 60 GB
# under $CEF_SRC, no root. No H.264/AAC: the codecs stay as in stock CEF. A rerun after a stop continues.
#   scripts/build-cef-linux.sh [--patch-only]     CEF_SRC=~/cef-src-linux  JOBS=4
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
export CEF_SRC="${CEF_SRC:-$HOME/cef-src-linux}"
JOBS="${JOBS:-$(nproc)}"
NAME=$(grep -o "cef_binary_[^']*" "$ROOT/scripts/fetch-cef-linux.sh" | head -1)
CHROMIUM=$(sed -E 's/.*chromium-([0-9.]+)_.*/\1/' <<<"$NAME")
CEF_COMMIT=$(sed -E 's/.*\+g([0-9a-f]+)\+.*/\1/' <<<"$NAME")
BRANCH=$(cut -d. -f3 <<<"$CHROMIUM")  # CEF names its release branches after Chromium's build number.
CHROMIUM_PATCHES=(roar_devtools_page_target roar_devtools_create_target)
CEF_PATCHES=(roar_browser_contents roar_create_target)
# use_sysroot: compile against Chromium's own Debian sysroot, so the machine needs no -dev packages, no feature is cut
# and the result runs on older distributions. No ThinLTO, CFI or symbols: the link then fits in 16 GB of memory.
export GN_DEFINES="is_official_build=true use_sysroot=true symbol_level=0 is_cfi=false use_thin_lto=false chrome_pgo_phase=0 proprietary_codecs=false ffmpeg_branding=Chromium"
export GN_OUT_CONFIGS=Release_GN_x64 CEF_INSTALL_SYSROOT=amd64
SRC="$CEF_SRC/chromium/src" OUT=out/Release_GN_x64
mkdir -p "$CEF_SRC"

if [[ ! -f "$CEF_SRC/.checkout-done" ]]; then
  # A half-finished checkout skips its hooks on a second try: begin clean.
  rm -rf "$CEF_SRC/chromium"
  curl -sfL -o "$CEF_SRC/automate-git.py" \
    "https://bitbucket.org/chromiumembedded/cef/raw/$CEF_COMMIT/tools/automate/automate-git.py"
  python3 "$CEF_SRC/automate-git.py" --download-dir="$CEF_SRC" --branch="$BRANCH" --checkout="$CEF_COMMIT" \
    --chromium-checkout="refs/tags/$CHROMIUM" --x64-build --no-debug-build --no-chromium-history --no-build --no-distrib
  touch "$CEF_SRC/.checkout-done"
fi
export DEPOT_TOOLS_UPDATE=0 PATH="$CEF_SRC/depot_tools:$PATH"

# Chromium-side patches join CEF's own patch list; CEF-side ones go straight onto a clean cef tree.
cd "$SRC/cef"
git checkout -q -- . && git clean -fdq libcef patch
for p in "${CHROMIUM_PATCHES[@]}"; do
  cp -f "$ROOT/scripts/cef-patches/chromium/$p.patch" patch/patches/
  sed -i "\$s/^]/  , { 'name': '$p' }\n]/" patch/patch.cfg
  grep -q "'$p'" patch/patch.cfg || { echo "patch.cfg did not take $p" >&2; exit 1; }
done
for p in "${CEF_PATCHES[@]}"; do patch -d "$SRC" -p1 -N -s <"$ROOT/scripts/cef-patches/cef/$p.patch"; done
# The version script hides every symbol but cef_*: without this, Roar's dlsym of roar_set_create_target_hook is null.
sed -i 's/global: cef_\*;/global: cef_*; roar_*;/' libcef_dll/libcef.lst
grep -q 'roar_\*;' libcef_dll/libcef.lst || { echo "libcef.lst changed: export roar_* by hand" >&2; exit 1; }
[[ "${1:-}" == --patch-only ]] && exit 0

python3 tools/gclient_hook.py
grep -q 'use_sysroot=true' "$SRC/$OUT/args.gn" || { echo "args.gn lacks the sysroot" >&2; exit 1; }
(cd "$SRC" && autoninja -C "$OUT" -j "$JOBS" cefclient chrome_sandbox)

rm -rf binary_distrib
(cd tools && python3 make_distrib.py --output-dir=../binary_distrib --allow-partial --ninja-build --x64-build \
  --minimal --no-archive --no-docs)
REL="binary_distrib/$NAME/Release"
strip --strip-unneeded "$REL"/*.so "$REL"/*.so.1 "$REL/chrome-sandbox"
[[ $(nm -D --defined-only "$REL/libcef.so") == *roar_set_create_target_hook* ]] || { echo "the hook is not exported" >&2; exit 1; }
mkdir -p "$CEF_SRC/package"
tar -C binary_distrib -cjf "$CEF_SRC/package/${NAME}_patched.tar.bz2" "$NAME"
cd "$CEF_SRC/package"
sha256sum "${NAME}_patched.tar.bz2" >SHA256SUMS
{ echo "$NAME"; echo "Patches: ${CHROMIUM_PATCHES[*]} ${CEF_PATCHES[*]}, libcef.lst exports roar_*"; echo "GN_DEFINES: $GN_DEFINES"; cat SHA256SUMS; } >BUILD-RECORD.txt
echo "done: ROAR_CEF_LINUX_ARCHIVE=$PWD/${NAME}_patched.tar.bz2 scripts/build-linux.sh"
