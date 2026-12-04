#!/usr/bin/env bash
# Writes appcast-windows-<arch>.xml in the current directory (the WinSparkle feed; windows.yml's appcast job
# runs it inside a gh-pages checkout) for one release installer. A feed that already offers this exact installer (same version, length and EdDSA
# signature, which is deterministic) is left untouched, so a re-run never commits a pubDate-only change.
# Usage: scripts/windows-appcast.sh <tag> <arch> <build number> <installer> <edSignature> <owner/repo> [beta]
# With "beta" it writes appcast-windows-<arch>-beta.xml (every release, windows.yml) instead of the stable feed
# (the weekly promotion, promote-stable.yml). WinSparkle has no channels, so each channel is a feed of its own.
set -euo pipefail
TAG=$1 ARCH=$2 BUILD=$3 FILE=$4 SIG=$5 REPO=$6 CHANNEL=${7:-}
[[ -z $CHANNEL || $CHANNEL == beta ]] || { echo "windows-appcast.sh: channel must be beta or empty, not $CHANNEL" >&2; exit 1; }
SHORT=${TAG#v} NAME=$(basename "$FILE") FEED=appcast-windows-$ARCH${CHANNEL:+-$CHANNEL}.xml
LEN=$(($(wc -c <"$FILE")))
NEW="$(mktemp)"
trap 'rm -f "$NEW"' EXIT
cat >"$NEW" <<XML
<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Roar for Windows ($ARCH${CHANNEL:+, $CHANNEL})</title>
    <item>
      <title>Roar $SHORT</title>
      <sparkle:releaseNotesLink>https://github.com/$REPO/releases/tag/$TAG</sparkle:releaseNotesLink>
      <pubDate>$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S +0000')</pubDate>
      <enclosure url="https://github.com/$REPO/releases/download/$TAG/$NAME" sparkle:version="$BUILD" sparkle:shortVersionString="$SHORT" sparkle:os="windows" sparkle:installerArguments="/SILENT /SP- /NOCANCEL /NORESTART" sparkle:edSignature="$SIG" length="$LEN" type="application/octet-stream"/>
    </item>
  </channel>
</rss>
XML
if [[ -f $FEED ]] && cmp -s <(grep -v '<pubDate>' "$FEED") <(grep -v '<pubDate>' "$NEW"); then
  echo "$FEED already offers $TAG with this installer; left as is"
else
  mv "$NEW" "$FEED"
  echo "$FEED now offers $TAG ($NAME, $LEN bytes)"
fi
