#!/usr/bin/env bash
# Weekly stable release (README "Updates"): makes the newest green beta stable for everyone.
# Run by .github/workflows/promote-stable.yml (Mondays 14:00 UTC, or by hand); runs locally too with DRY_RUN=1.
#
# Green: a beta item in gh-pages appcast.xml, newer than the current stable, at least MIN_AGE_HOURS old, whose
# GitHub release has its Mac DMG and no "[no-promote]" in its notes, and (unless WINDOWS_PAUSED=1) whose
# windows.yml run succeeded and attached the Windows installer. VERSION=<x.y.z> promotes that beta instead
# (no age check; the other checks stay).
#
# Promoting: the GitHub release stops being a pre-release and becomes "latest" with the notes of every beta
# since the last stable; the Mac feed item loses its beta channel and gets those notes; the Windows stable feed
# (appcast-windows-x64.xml) offers the same version's installer, EdDSA-signed with ED_KEY. Nothing is rebuilt
# or re-signed on the Mac: the beta's notarized DMG is the stable one.
#
# Env: GH_TOKEN, GITHUB_REPOSITORY (default roarbrowser/roar), VERSION, MIN_AGE_HOURS (24), DRY_RUN (1: report only),
#      WINDOWS_PAUSED, ED_KEY (the WinSparkle EdDSA private key, PEM; not needed for a dry run).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
REPO="${GITHUB_REPOSITORY:-roarbrowser/roar}"
MIN_AGE_HOURS="${MIN_AGE_HOURS:-24}"
VERSION="${VERSION:-}"
DRY="${DRY_RUN:-}"; [[ $DRY == true || $DRY == 1 ]] && DRY=1 || DRY=
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
say() { echo "$*"; echo "$*" >>"$SUMMARY"; }

WORK="$(mktemp -d)"
cleanup() { git worktree remove --force "$WORK/pages" 2>/dev/null || true; rm -rf "$WORK"; }
trap cleanup EXIT
git fetch -q origin gh-pages
git worktree add -q --detach "$WORK/pages" FETCH_HEAD
FEED="$WORK/pages/appcast.xml"
[[ -f $FEED ]] || { echo "promote-stable.sh: gh-pages has no appcast.xml" >&2; exit 1; }

read -r S_VER S_BUILD < <(python3 scripts/appcast.py stable "$FEED"; echo)
S_BUILD="${S_BUILD:-0}"
say "Current stable: ${S_VER:-none} (build $S_BUILD)"

now=$(date +%s) PICK= P_BUILD=
while read -r ver build when; do
  [[ -n $ver ]] || continue
  (( build > S_BUILD )) || continue
  [[ -z $VERSION || $ver == "$VERSION" ]] || continue
  why=
  if [[ -z $VERSION ]] && (( now - when < MIN_AGE_HOURS * 3600 )); then
    why="only $(( (now - when) / 3600 )) h old (needs $MIN_AGE_HOURS h)"
  fi
  if [[ -z $why ]]; then
    rel="$(gh release view "v$ver" -R "$REPO" --json isDraft,body,assets 2>/dev/null || true)"
    if [[ -z $rel ]]; then why="no GitHub release v$ver"
    elif [[ "$(jq -r .isDraft <<<"$rel")" == true ]]; then why="release is a draft"
    elif ! jq -e --arg n "Roar-$ver.dmg" '.assets | any(.name == $n)' <<<"$rel" >/dev/null; then why="release has no Roar-$ver.dmg"
    elif jq -e '.body | contains("[no-promote]")' <<<"$rel" >/dev/null; then why="marked [no-promote]"
    elif [[ ${WINDOWS_PAUSED:-} != 1 ]]; then
      sha="$(gh api "repos/$REPO/commits/v$ver" -q .sha 2>/dev/null || true)"
      ok="$(gh run list -R "$REPO" -w windows.yml -c "$sha" --json conclusion -q 'map(select(.conclusion == "success")) | length' 2>/dev/null || echo 0)"
      if [[ -z $sha || ${ok:-0} == 0 ]]; then why="no successful windows.yml run for its commit"
      elif ! jq -e '.assets | any(.name == "Roar-windows-x64-setup.exe")' <<<"$rel" >/dev/null; then why="release has no Windows installer"
      fi
    fi
  fi
  if [[ -n $why ]]; then say "- skip $ver: $why"; continue; fi
  PICK=$ver P_BUILD=$build
  break
done < <(python3 scripts/appcast.py betas "$FEED")

if [[ -z $PICK ]]; then
  say "Nothing to promote${VERSION:+ ($VERSION is not a green beta newer than ${S_VER:-stable})}; stable stays ${S_VER:-as is}."
  [[ -z $VERSION ]] || exit 1
  exit 0
fi
TAG="v$PICK"
say "Promoting $PICK (build $P_BUILD) to stable"

# Notes: every beta after the last stable, newest first.
python3 scripts/appcast.py notes "$FEED" "$S_BUILD" "$P_BUILD" html >"$WORK/notes.html"
python3 scripts/appcast.py notes "$FEED" "$S_BUILD" "$P_BUILD" md >"$WORK/notes.md"

# The release page: weekly notes on top, then the beta's download and license text (its "Beta release" line dropped).
old_body="$(gh release view "$TAG" -R "$REPO" --json body -q .body)"
{
  echo "Stable release. Changes since ${S_VER:-the last stable}:"
  echo
  cat "$WORK/notes.md"
  V="$PICK" python3 -c 'import os, sys; b = sys.stdin.read(); i = b.find("Roar-" + os.environ["V"] + ".dmg is for"); print(b[i:] if i >= 0 else "")' <<<"$old_body"
} >"$WORK/release.md"

WIN=
if [[ ${WINDOWS_PAUSED:-} != 1 ]] && gh release view "$TAG" -R "$REPO" --json assets -q '.assets[].name' | grep -qx 'Roar-windows-x64-setup.exe'; then WIN=1; fi
if [[ -n $WIN && -z $DRY ]]; then
  [[ -n ${ED_KEY:-} ]] || { echo "promote-stable.sh: ED_KEY is needed to sign the Windows stable feed" >&2; exit 1; }
  (umask 077; printf '%s\n' "$ED_KEY" >"$WORK/ed.pem")
  # The key must match the public key compiled into that release, or every update would be rejected (as windows.yml).
  pub=$(openssl pkey -in "$WORK/ed.pem" -pubout -outform DER | tail -c 32 | base64 | tr -d '\n')
  git fetch -q --tags origin
  git show "$TAG:src/win/platform.cc" | grep -qF "\"$pub\"" || { echo "ED_KEY does not match $TAG's public key" >&2; exit 1; }
  wbuild=$(git show "$TAG:resources/Info.plist.in" | sed -n 's/.*CFBundleVersion<\/key><string>\([^<]*\).*/\1/p')
  f=Roar-windows-x64-setup.exe
  gh release download "$TAG" -R "$REPO" -p "$f" -D "$WORK"
  sig=$(openssl pkeyutl -sign -inkey "$WORK/ed.pem" -rawin -in "$WORK/$f" | base64 | tr -d '\n')
  rm -f "$WORK/ed.pem"
fi
# The feed edits, applied again on a fresh gh-pages if a push loses a race (release.sh and windows.yml push there).
apply_feeds() {
  python3 "$ROOT/scripts/appcast.py" promote "$FEED" "$PICK" "$WORK/notes.html"
  [[ -z $WIN || -n $DRY ]] || (cd "$WORK/pages" && bash "$ROOT/scripts/windows-appcast.sh" "$TAG" x64 "$wbuild" "$WORK/$f" "$sig" "$REPO")
}
apply_feeds

if [[ -n $DRY ]]; then
  say "Dry run: nothing pushed or edited."
  say "Windows stable feed would move to $PICK: $([[ -n $WIN ]] && echo yes || echo no)"
  echo "--- release notes for $TAG ---"; cat "$WORK/release.md"
  echo "--- gh-pages appcast.xml change ---"; git -C "$WORK/pages" --no-pager diff --stat; git -C "$WORK/pages" --no-pager diff | head -80
  exit 0
fi

# Release first: a rerun after a failed feed push finds the same beta and finishes the job.
gh release edit "$TAG" -R "$REPO" --prerelease=false --latest --notes-file "$WORK/release.md" >/dev/null
cd "$WORK/pages"
git config user.name roarbrowser
git config user.email 342802191+roarbrowser@users.noreply.github.com
git add -A .
git commit -qm "Promote $PICK to stable"
for i in 1 2 3; do
  git push -q origin HEAD:gh-pages && break
  [[ $i == 3 ]] && { echo "promote-stable.sh: could not push gh-pages; rerun the workflow" >&2; exit 1; }
  sleep 10
  git fetch -q origin gh-pages && git reset -q --hard FETCH_HEAD
  apply_feeds
  git add -A .
  git commit -qm "Promote $PICK to stable"
done
say "Stable is now $PICK (Mac feed$([[ -n $WIN ]] && echo ", Windows feed") and the GitHub release)."
say "Installs up to 1.43.11 (they read main's appcast.xml) and the Homebrew cask follow with the next release.sh run."
