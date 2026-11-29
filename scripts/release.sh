#!/usr/bin/env bash
# Cuts a release: bumps the version, builds, packs Roar-<version>.dmg, commits,
# tags, pushes and publishes a GitHub release with the DMG attached.
# Usage: scripts/release.sh <version> [notes]    e.g. scripts/release.sh 0.1.1 "Cleans Outlook and Teams links"
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

VERSION="${1:?usage: scripts/release.sh <version> [notes]}"
# Releases run through the maintainer's wrapper, which unlocks the Developer ID keychain and passes the Sparkle and
# notary keys. Run directly, this script only works while that keychain happens to be unlocked, and otherwise fails
# partway (after the version bump). ROAR_RELEASE_ALLOW_DIRECT=1 overrides on a machine set up differently.
if [[ -z ${ROAR_RELEASE_VIA_WRAPPER:-} && -z ${ROAR_RELEASE_ALLOW_DIRECT:-} ]]; then
  echo "release.sh: run releases through ~/.config/roarbrowser-bot/release.sh <version> \"<notes>\" (it unlocks signing" >&2
  echo "and passes the Sparkle and notary keys); set ROAR_RELEASE_ALLOW_DIRECT=1 only if this machine signs without it" >&2
  exit 1
fi
NOTES="${2:-}"
TAG="v$VERSION"
PLIST=resources/Info.plist.in
# GitHub actions on roarbrowser/roar run as the roarbrowser-bot app when its token script exists,
# so releases and pushes never show a personal account. A fresh token per call: they expire after 1h.
BOT=~/.config/roarbrowser-bot/token.sh
if [[ -x $BOT ]]; then
  gh() { GH_TOKEN="$("$BOT")" command gh "$@"; }
  push() { git push "https://x-access-token:$("$BOT")@github.com/roarbrowser/roar.git" "$@"; }
else
  push() { git push origin "$@"; }
fi

# Release commits go to main: windows.yml only attaches Windows builds for a main push (or a tag dispatch).
git fetch -q origin main
git merge-base --is-ancestor origin/main HEAD || { echo "HEAD is not ahead of origin/main; rebase first (release.sh pushes HEAD to main)" >&2; exit 1; }
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "working tree dirty; commit first" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && { echo "$TAG already exists" >&2; exit 1; }
# One appcast item per version: a feed that already has this version means a rerun or a reused version.
for f in appcast.xml appcast-intel.xml; do
  [[ -f $f ]] && grep -qF "<sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>" "$f" && { echo "release.sh: $f already has an item for $VERSION; not adding another" >&2; exit 1; }
done
# API-key notarization needs all three, checked before anything is edited or built.
[[ -z ${ROAR_NOTARY_API_KEY:-} || ( -n ${ROAR_NOTARY_KEY_ID:-} && -n ${ROAR_NOTARY_ISSUER:-} && -f $ROAR_NOTARY_API_KEY ) ]] ||
  { echo "release.sh: ROAR_NOTARY_API_KEY needs ROAR_NOTARY_KEY_ID, ROAR_NOTARY_ISSUER and an existing key file" >&2; exit 1; }
[[ -z ${ROAR_SPARKLE_KEY_FILE:-} || -f $ROAR_SPARKLE_KEY_FILE ]] || { echo "release.sh: no ROAR_SPARKLE_KEY_FILE at $ROAR_SPARKLE_KEY_FILE" >&2; exit 1; }

# Version lives in Info.plist.in. Sparkle compares the build number (CFBundleVersion against
# sparkle:version), so it must rise with every release: major*10000 + minor*100 + patch (0.17.0 -> 1700).
# Builds before 0.17 all said 1, which Sparkle ranked above every "0.x.y" it was offered.
BUILD=$(awk -F. '{print $1 * 10000 + $2 * 100 + $3}' <<<"$VERSION")
(( BUILD > 1 )) || { echo "version $VERSION gives build number $BUILD" >&2; exit 1; }
sed -i '' -E "s|(<key>CFBundleShortVersionString</key><string>)[^<]*|\1$VERSION|" "$PLIST"
sed -i '' -E "s|(<key>CFBundleVersion</key><string>)[^<]*|\1$BUILD|" "$PLIST"

# Public builds use the company Developer ID when it is in the keychain, else ad-hoc:
# an Apple Development identity embeds the developer's real name. The company is HighAcre Labs (team
# 8Q8UR4R4JU, as in build.sh); the keychain may still hold the old Outsource Wisely Developer ID, so match the team.
DEVID="$(security find-identity -v -p codesigning | awk -F'"' '/Developer ID Application/ && index($2, "(8Q8UR4R4JU)") {print $2; exit}')"
# One DMG per Mac, never universal: Roar-<v>.dmg (Apple Silicon; the name Sparkle and Homebrew
# have always used) and, with ROAR_INTEL=1 and third_party/cef-x64, Roar-<v>-intel.dmg with its own feed.
# Intel is opt-in: the staged x64 CEF alone shipped Intel builds while Intel was frozen (1.7.7).
INTEL=; [[ ${ROAR_INTEL:-} == 1 ]] && { [[ -d third_party/cef-x64 ]] || { echo "release.sh: ROAR_INTEL=1 needs third_party/cef-x64" >&2; exit 1; }; INTEL=1; }
ARCHES=(arm64); [[ -n $INTEL ]] && ARCHES+=(x64)
# x64 notices need their own committed copy (build.sh diffs against it); refuse until it exists.
[[ -z $INTEL ]] || git ls-files --error-unmatch THIRD_PARTY_NOTICES-x64.txt >/dev/null 2>&1 || { echo "release.sh: third_party/cef-x64 exists but THIRD_PARTY_NOTICES-x64.txt is not committed (scripts/gen-notices.sh third_party/cef-x64)" >&2; exit 1; }
# ALLOW_HEVC=1 is for local builds only; shipping HEVC needs clearance, not an env override.
[[ -z ${ALLOW_HEVC:-} ]] || { echo "release.sh: unset ALLOW_HEVC; releases never bypass the HEVC gate" >&2; exit 1; }
# Never delete old releases or tags: shipped notices and 3-year written offers point at their source assets.
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
# HighAcre's notarytool profile (store-credentials with HighAcre's App Store Connect key); ROAR_NOTARY_KEYCHAIN
# names the keychain it was stored in when that keychain is not the default one.
ROAR_NOTARY_PROFILE="${ROAR_NOTARY_PROFILE:-roar-highacre}"
NOTARIZED=1 DMGS=() FEEDS=()
for ARCH in "${ARCHES[@]}"; do
  if [[ $ARCH == x64 ]]; then APP="$ROOT/build-x64/src/Release/Roar.app" SUFFIX=-intel FEED=appcast-intel.xml
  else APP="$ROOT/build/src/Release/Roar.app" SUFFIX= FEED=appcast.xml; fi
  # build.sh runs the notices gates and, with ROAR_RELEASE=ON, the codec gate (dSYM kept beside the CEF).
  # DMGs come only from here.
  ROAR_ARCH=$ARCH ROAR_RELEASE=ON ROAR_SIGN_IDENTITY="${ROAR_SIGN_IDENTITY:-${DEVID:--}}" bash scripts/build.sh
  DMG="$ROOT/build/Roar-$VERSION$SUFFIX.dmg"
  # "Uninstall Roar.app" for the DMG, signed like Roar (the DMG's notarization covers it).
  UNINST="$ROOT/build/dmg-extra$SUFFIX/Uninstall Roar.app"
  rm -rf "$(dirname "$UNINST")" && mkdir -p "$(dirname "$UNINST")"
  osacompile -o "$UNINST" packaging/dmg/uninstall.applescript
  cp resources/uninstall-roar.sh "$UNINST/Contents/Resources/"
  U_ID="${ROAR_SIGN_IDENTITY:-${DEVID:--}}"
  codesign --force --sign "$U_ID" $([ "$U_ID" = - ] || echo --options runtime --timestamp) "$UNINST"
  rm -f "$DMG"
  # dmgbuild writes the window layout (background arrow, icon spots) straight into
  # .DS_Store, so no Finder window opens. Without uv, a plain DMG with the same two items.
  if command -v uvx >/dev/null; then
    uvx --from dmgbuild dmgbuild -s packaging/dmg/settings.py -D app="$APP" -D uninstaller="$UNINST" -D dmgdir="$ROOT/packaging/dmg" "Roar $VERSION" "$DMG"
  else
    echo "uvx not found: building a DMG without the background" >&2
    rm -rf "$STAGE"/*
    ditto "$APP" "$STAGE/Roar.app"
    ln -s /Applications "$STAGE/Applications"
    ditto "$UNINST" "$STAGE/Uninstall Roar.app"
    hdiutil create -quiet -volname "Roar $VERSION" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
  fi

  # Notarize when the app carries a Developer ID signature and a notarytool keychain
  # profile is named (xcrun notarytool store-credentials <name>; ROAR_NOTARY_PROFILE=<name>),
  # or an App Store Connect API key is given (ROAR_NOTARY_API_KEY=<.p8>, _KEY_ID, _ISSUER) for
  # shells that can't reach the login keychain, such as SSH.
  # Read the signature once: under pipefail, `codesign | grep -q` fails whenever grep exits early.
  SIGN_ID="$(codesign -dvv "$APP" 2>&1 | sed -n 's/^Authority=\(Developer ID Application.*\)/\1/p' | head -1 || true)"
  if [[ -n "$SIGN_ID" && -n "${ROAR_NOTARY_PROFILE:-}" ]]; then
    codesign --force --timestamp --sign "$SIGN_ID" "$DMG"
    if [[ -n ${ROAR_NOTARY_API_KEY:-} ]]; then
      xcrun notarytool submit "$DMG" --key "$ROAR_NOTARY_API_KEY" --key-id "$ROAR_NOTARY_KEY_ID" --issuer "$ROAR_NOTARY_ISSUER" --wait
    else
      xcrun notarytool submit "$DMG" --keychain-profile "$ROAR_NOTARY_PROFILE" ${ROAR_NOTARY_KEYCHAIN:+--keychain "$ROAR_NOTARY_KEYCHAIN"} --wait
    fi
    xcrun stapler staple "$DMG"
  else
    NOTARIZED=0
    echo "not notarizing: needs a Developer ID Application identity and ROAR_NOTARY_PROFILE" >&2
  fi
  [[ $ARCH == arm64 ]] && SHA="$(shasum -a 256 "$DMG" | cut -d' ' -f1)"

  # Sparkle appcast entry; sign_update reads the EdDSA private key from the login keychain,
  # or from ROAR_SPARKLE_KEY_FILE where the keychain is out of reach (SSH).
  SIG="$(third_party/Sparkle/bin/sign_update ${ROAR_SPARKLE_KEY_FILE:+--ed-key-file "$ROAR_SPARKLE_KEY_FILE"} "$DMG")"   # sparkle:edSignature="..." length="..."
  ITEM="    <item>
      <title>$VERSION</title>
      <pubDate>$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')</pubDate>
      <sparkle:version>$BUILD</sparkle:version>
      <sparkle:shortVersionString>$VERSION</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <description><![CDATA[${NOTES//]]>/]]]]><![CDATA[>}]]></description>
      <enclosure url=\"https://github.com/roarbrowser/roar/releases/download/$TAG/Roar-$VERSION$SUFFIX.dmg\" type=\"application/octet-stream\" $SIG/>
    </item>"
  [[ -f $FEED ]] || sed -n '1,/<channel>/p;/<\/channel>/,$p' appcast.xml | sed '/<item>/,/<\/item>/d' >"$FEED"
  ITEM="$ITEM" perl -0pi -e 's|(\s*</channel>)|\n$ENV{ITEM}$1|' "$FEED"
  DMGS+=("$DMG") FEEDS+=("$FEED")
done
# The Homebrew cask (packaging/homebrew/roar.rb) pins this version and checksum.
sed -i '' -E "s|^  version \"[^\"]*\"|  version \"$VERSION\"|; s|^  sha256 \"[^\"]*\"|  sha256 \"$SHA\"|" packaging/homebrew/roar.rb

# Fetched before the release commit: a failed download used to leave a pushed appcast pointing at a missing DMG.
# Corresponding source the notices point to: the pinned uBO Lite zip, and Roar's CEF patches plus GN args.
UBOL_VERSION="$(sed -n "s/^VERSION='\(.*\)'/\1/p" scripts/fetch-ubol.sh)"
UBOL_ZIP="$STAGE/uBOLite_$UBOL_VERSION.chromium.zip"
curl -sfL -o "$UBOL_ZIP" "https://github.com/uBlockOrigin/uBOL-home/releases/download/$UBOL_VERSION/uBOLite_$UBOL_VERSION.chromium.zip"
echo "$(sed -n "s/^SHA256='\(.*\)'/\1/p" scripts/fetch-ubol.sh)  $UBOL_ZIP" | shasum -a 256 -c -
# Same args file the notices were generated from (arm64 CEF), so the tarball matches "the args above".
cp "$(scripts/cef-args-gn.sh third_party/cef || [[ $? == 2 ]])" "$STAGE/gn-args.txt"
GN_FILES=(gn-args.txt)
# The Intel notices name gn-args-x64.txt (gen-notices.sh), so stage the x64 CEF's args under that name.
if [[ -n $INTEL ]]; then
  cp "$(scripts/cef-args-gn.sh third_party/cef-x64 || [[ $? == 2 ]])" "$STAGE/gn-args-x64.txt"
  GN_FILES+=(gn-args-x64.txt)
  # One FFmpeg/Chromium source set serves both arches only while both CEFs are the same version.
  cmp -s <(sed -n 's/^CEF Version: *//p' third_party/cef/README.txt) <(sed -n 's/^CEF Version: *//p' third_party/cef-x64/README.txt) \
    || { echo "release.sh: arm64 and x64 CEF versions differ; publish per-arch FFmpeg/Chromium source" >&2; exit 1; }
fi
tar -czf "$STAGE/roar-cef-patches.tar.gz" -C scripts cef-patches -C "$STAGE" "${GN_FILES[@]}"
UBOL_SRC="$STAGE/uBOL-home-$UBOL_VERSION.tar.gz"
curl -sfL -o "$UBOL_SRC" "https://github.com/uBlockOrigin/uBOL-home/archive/refs/tags/$UBOL_VERSION.tar.gz"
FFMPEG_REV="$(cat licenses/ffmpeg-revision)"
FFMPEG_SRC="$STAGE/ffmpeg-$FFMPEG_REV.tar.gz"
curl -sfL -o "$FFMPEG_SRC" "https://chromium.googlesource.com/chromium/third_party/ffmpeg/+archive/$FFMPEG_REV.tar.gz"
# A truncated download would ship as the GPL/LGPL source; check the archives open.
tar -tzf "$UBOL_SRC" >/dev/null
tar -tzf "$FFMPEG_SRC" >/dev/null
git add "$PLIST" "${FEEDS[@]}" packaging/homebrew/roar.rb
git commit -q -m "Release $VERSION"
git tag "$TAG"
# Tag and release first, appcast (main) last: Sparkle reads main/appcast.xml, so it must never point at a missing DMG.
push -q "$TAG"

BODY="Roar-$VERSION.dmg is for Apple Silicon Macs$([[ ${#DMGS[@]} -gt 1 ]] && echo ", Roar-$VERSION-intel.dmg for Intel Macs" || true). Open the DMG and drag Roar to Applications.

You only need the DMG. The other files are source code that Roar's open-source licenses require: FFmpeg (LGPL), uBlock Origin Lite (GPL) and Roar's Chromium/CEF patches."
[[ $NOTARIZED == 1 ]] || BODY="$BODY

The app is not notarized. On first launch, open System Settings › Privacy & Security and click Open Anyway, or run \`xattr -dr com.apple.quarantine /Applications/Roar.app\`."
[[ -n "$NOTES" ]] && BODY="$NOTES

$BODY"
gh release create "$TAG" "${DMGS[@]}" "$UBOL_ZIP" "$UBOL_SRC" "$FFMPEG_SRC" "$STAGE/roar-cef-patches.tar.gz" --title "Roar $VERSION" --notes "$BODY"
# Older releases live on GitHub only; keep just this release's DMGs locally.
find "$ROOT/build" -maxdepth 1 -name 'Roar-*.dmg' ! -name "Roar-$VERSION.dmg" ! -name "Roar-$VERSION-intel.dmg" -delete
push -q HEAD:main
# The tap (roarbrowser/homebrew-tap, Casks/roar.rb) is what `brew install` reads.
TAP_SHA="$(gh api repos/roarbrowser/homebrew-tap/contents/Casks/roar.rb -q .sha)"
gh api -X PUT repos/roarbrowser/homebrew-tap/contents/Casks/roar.rb -f message="roar $VERSION" \
  -f content="$(base64 < packaging/homebrew/roar.rb)" -f sha="$TAP_SHA" \
  -f 'author[name]=roarbrowser' -f 'author[email]=342802191+roarbrowser@users.noreply.github.com' \
  -f 'committer[name]=roarbrowser' -f 'committer[email]=342802191+roarbrowser@users.noreply.github.com' >/dev/null
# Windows: the main push's windows.yml run attaches the zips and installers. Wait for it, and
# re-run it for the tag if the assets still are not there (as 0.37.4 needed).
# Repo variable WINDOWS_PAUSED=1 (gh variable set) skips Windows: windows.yml publishes nothing then.
if [[ "$(gh variable get WINDOWS_PAUSED 2>/dev/null || true)" == 1 ]]; then echo "released $TAG (sha256 $SHA); Windows paused"; exit 0; fi
REL_SHA="$(git rev-parse HEAD)" RUN=
for _ in $(seq 1 30); do
  RUN="$(gh run list -w windows.yml -c "$REL_SHA" -L 1 --json databaseId -q '.[0].databaseId')"; [[ -n $RUN ]] && break; sleep 10
done
# Wait for the run itself to finish before judging its assets. `gh run watch` gave up on one HTTP 502 in
# 1.24.0 while the run went on, so a second run was dispatched, rebuilt the installer and committed the
# Windows appcast twice. Poll its status instead (API errors just poll again), up to the 6 h job limit.
if [[ -n $RUN ]]; then
  ST=
  for _ in $(seq 1 800); do ST="$(gh run view "$RUN" --json status -q .status 2>/dev/null || true)"; [[ $ST == completed ]] && break; sleep 30; done
  [[ $ST == completed ]] || { echo "windows.yml run $RUN still not finished; not dispatching another (check it by hand)" >&2; exit 1; }
  [[ "$(gh run view "$RUN" --json conclusion -q .conclusion 2>/dev/null || true)" == success ]] || echo "windows.yml run $RUN did not succeed" >&2
else
  echo "windows.yml run for $REL_SHA was not found" >&2
fi
# Read the list first: under pipefail, `gh ... | grep -q` fails whenever grep exits early.
ASSETS="$(gh release view "$TAG" --json assets -q '.assets[].name' || true)"
if ! grep -q 'windows-x64-setup.exe' <<<"$ASSETS"; then
  echo "Windows assets missing; dispatching windows.yml tag=$TAG" >&2
  LAST="$(gh run list -w windows.yml -e workflow_dispatch -L 1 --json databaseId -q '.[0].databaseId')"
  gh workflow run windows.yml --ref main -f tag="$TAG"
  # Wait for the new run: the newest one may still be an older, finished run.
  for _ in $(seq 1 30); do
    sleep 5; RUN="$(gh run list -w windows.yml -e workflow_dispatch -L 1 --json databaseId -q '.[0].databaseId')"; [[ $RUN != "$LAST" ]] && break
  done
  [[ $RUN != "$LAST" ]] || { echo "dispatched windows.yml run not found" >&2; exit 1; }
  gh run watch "$RUN" --exit-status >/dev/null
fi
echo "released $TAG (sha256 $SHA)"
