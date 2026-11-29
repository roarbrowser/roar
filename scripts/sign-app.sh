#!/usr/bin/env bash
# Signs a built Roar.app: nested code first, then the app. build.sh runs it after every build, and the release daemon
# (hermit-kit roarrelease/, user roarrelease) runs a pinned copy of it to sign releases with the Developer ID it keeps.
# A change here reaches releases only after Kes re-runs the kit's roarrelease/setup.sh.
# Usage: scripts/sign-app.sh <Roar.app>
#   ROAR_SIGN_IDENTITY  identity to sign with (default: the team's Developer ID, else Apple Development, else ad-hoc)
#   ROAR_HARDENED=1     hardened runtime, timestamp and entitlements with any identity (to test locally)
#   ROAR_ENTITLEMENTS   default resources/Roar.entitlements
#   ROAR_PROFILE        default resources/Roar.provisionprofile
#   ROAR_SIGN_WORK      folder for the app's generated entitlements (default: the build folder holding src/Release/Roar.app)
#   ROAR_SIGN_KEYCHAIN  look for the identity only in this keychain (the release daemon's)
set -euo pipefail
APP="${1:?usage: scripts/sign-app.sh <Roar.app>}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RES="$APP/Contents/Resources"
ENT="${ROAR_ENTITLEMENTS:-$ROOT/resources/Roar.entitlements}"
WORK="${ROAR_SIGN_WORK:-$(cd "$APP/../../.." && pwd)}"
KC=()
if [[ -n ${ROAR_SIGN_KEYCHAIN:-} ]]; then KC=(--keychain "$ROAR_SIGN_KEYCHAIN"); fi
# Ad-hoc signatures change every build, so macOS forgets privacy grants
# (Screen Recording loops on "Quit & Reopen"). Use a stable identity when one exists.
# A Developer ID identity (needed for notarized releases) wins over Apple Development;
# it signs with the hardened runtime, a secure timestamp and Roar.entitlements.
# ROAR_HARDENED=1 does the same with any identity, to test the hardened build locally.
# Roar is signed by HighAcre Labs (team 8Q8UR4R4JU). Signing keychains may still hold the old Outsource Wisely
# Developer ID, so pick the Developer ID by team, never the first one listed. ROAR_SIGN_IDENTITY overrides.
TEAM_ID=8Q8UR4R4JU
IDS="$(security find-identity -v -p codesigning ${ROAR_SIGN_KEYCHAIN:+"$ROAR_SIGN_KEYCHAIN"})"
SIGN_ID="${ROAR_SIGN_IDENTITY:-$(awk -F'"' -v t="($TEAM_ID)" '/Developer ID Application/ && index($2, t) {print $2; exit}' <<<"$IDS")}"
SIGN_ID="${SIGN_ID:-$(awk -F'"' '/Apple Development/{print $2; exit}' <<<"$IDS")}"
# Sign by hash: the same certificate in two keychains makes its name ambiguous to codesign.
SIGN_HASH="$(grep -F "\"$SIGN_ID\"" <<<"$IDS" | awk '{print $2; exit}' || true)"  # no match for ad-hoc "-"
SIGN_HASH="${SIGN_HASH:-$SIGN_ID}"
rm -f "$APP/Contents/embedded.provisionprofile"  # only the team's Developer ID build embeds it
if [[ "$SIGN_ID" == "Developer ID Application"* || "${ROAR_HARDENED:-}" == 1 ]]; then
  # --deep skips loose dylibs in CEF's Libraries folder (SwiftShader, Vulkan, the sandbox); notarization rejects them unsigned.
  find "$APP/Contents/Frameworks" -path '*/Libraries/*.dylib' -type f -print0 |
    xargs -0 codesign --force --options runtime --timestamp ${KC[@]+"${KC[@]}"} --sign "$SIGN_HASH"
  # Nested code first, each with Roar.entitlements: the CEF framework, the helper apps, Sparkle and the
  # executables in Resources (--deep skips Resources; roar-mcp (bun) needs the JIT entitlements too).
  # None of it may claim the app's application-identifier or keychain group below: a nested executable
  # claiming them without a profile of its own is killed at launch.
  for t in "$RES/roar-mcp" "$RES/roar-dictate" "$APP/Contents/Frameworks"/*; do
    codesign --force --deep --options runtime --timestamp --entitlements "$ENT" ${KC[@]+"${KC[@]}"} \
      --sign "$SIGN_HASH" "$t"
  done
  # Then the app itself, without --deep. With the team's Developer ID it also gets the keychain group Chromium's
  # Touch ID passkeys use (scripts/cef-patches/chromium/roar_webauthn_keychain_group.patch; change both
  # together), which macOS allows a Developer ID app only with an embedded provisioning profile that grants it.
  # resources/Roar.provisionprofile: "Roar Developer ID" (MAC_APP_DIRECT, App Store Connect id 98Q5K8VRS2,
  # bundle id com.roarbrowser.roar), made for HighAcre's Developer ID certificate K7724KX3H3, which expires
  # 2027-12-29; renew both (and recommit the profile) before then. Its own ExpirationDate is 2044-11-24.
  APP_ENT="$ENT"
  if [[ "$SIGN_ID" == "Developer ID Application:"*"($TEAM_ID)" ]]; then
    PROFILE="${ROAR_PROFILE:-$ROOT/resources/Roar.provisionprofile}"
    APP_ID="$TEAM_ID.com.roarbrowser.roar"
    security cms -D -i "$PROFILE" 2>/dev/null | grep -qF "<string>$APP_ID</string>" ||
      { echo "sign-app.sh: $PROFILE does not grant $APP_ID" >&2; exit 1; }
    cp "$PROFILE" "$APP/Contents/embedded.provisionprofile"
    APP_ENT="$WORK/Roar-app.entitlements"
    cp "$ENT" "$APP_ENT"
    /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string $APP_ID" \
      -c "Add :com.apple.developer.team-identifier string $TEAM_ID" \
      -c "Add :keychain-access-groups array" -c "Add :keychain-access-groups:0 string $APP_ID.webauthn" "$APP_ENT"
  fi
  codesign --force --options runtime --timestamp --entitlements "$APP_ENT" ${KC[@]+"${KC[@]}"} --sign "$SIGN_HASH" "$APP"
else
  codesign --force --sign "${SIGN_HASH:--}" "$RES/roar-mcp"  # --deep skips Resources
  codesign --force --sign "${SIGN_HASH:--}" "$RES/roar-dictate"
  codesign --force --deep --sign "${SIGN_HASH:--}" "$APP"
fi
