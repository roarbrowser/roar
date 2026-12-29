#!/usr/bin/env bash
# Weekly Roar CEF check: keeps scripts/fetch-cef.sh pinned to the newest stable CEF and cuts a
# beta whenever the pin moves. Run by the Hours job roar-chromium-update (Tuesday 10:00) or by
# hand; give the caller a long timeout: the CEF rebuild alone takes ~25-30 min (roar-cef-build
# stops oMLX while it builds) and the test suite takes hours more.
#
# stdout carries one outcome line and nothing else; everything else goes to
# ~/Library/Logs/Roar-cef/cef-update-check-<time>.log:
#   "CEF up to date: <name>"   the pin is the newest stable CEF; nothing is shipped (the job is silent)
#   "Shipped Roar <v> ..."     bumped, rebuilt, tested and released as a beta (roar-ship waits for
#                              Kes' signing acknowledgement before the beta is live)
#   "cef-update-check: <why>"  a failed resolve, build, test or ship: exit 1, and the pin, the
#                              FFmpeg revision and the notices are put back so the repo is clean
set -euo pipefail
ROOT="${ROAR_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$ROOT"
# build.sh and gen-notices.sh need bun; an unattended shell (Hours, cron) may not have it on PATH.
[[ -d "$HOME/.bun/bin" ]] && export PATH="$HOME/.bun/bin:$PATH"
FETCH="$ROOT/scripts/fetch-cef.sh"
FFREV_F="$ROOT/licenses/ffmpeg-revision"
NOTICES_F="$ROOT/THIRD_PARTY_NOTICES.txt"
PLIST="$ROOT/resources/Info.plist.in"
LOGDIR="$HOME/Library/Logs/Roar-cef"; mkdir -p "$LOGDIR"
LOG="$LOGDIR/cef-update-check-$(date +%Y%m%d-%H%M%S).log"
exec 3>&1                     # stdout keeps the outcome line
exec >>"$LOG" 2>&1            # every other line goes to the log
say() { echo "$*" >&3; }
step() { printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
BR=""
cleanup() {                   # leave the repo clean: the bump files back to HEAD, no stray branch
  git checkout -q -- "$FETCH" "$FFREV_F" "$NOTICES_F" 2>/dev/null || true
  if [[ $(git branch --show-current) != main ]]; then
    git checkout -q main 2>/dev/null || true
    [[ -z $BR ]] || git branch -q -D "$BR" 2>/dev/null || true
  fi
}
die() { say "cef-update-check: $*"; cleanup; exit 1; }

BOT="$HOME/.config/roarbrowser-bot/token.sh"
[[ -x $BOT ]] || die "~/.config/roarbrowser-bot/token.sh is missing or not executable"
# A token lasts one hour, the build and the suite take longer: each GitHub step below mints its own. git gets it through
# the environment of that one push, never through a URL, an argument or git's config. No token must stop the step: gh
# without one would act as another account.
"$BOT" >/dev/null || die "roarbrowser-bot gives no GitHub token"
push() {
  local t; t=$("$BOT") && [[ -n $t ]] || return 1
  ROAR_PUSH_TOKEN=$t GIT_TERMINAL_PROMPT=0 git -c credential.helper= \
    -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$ROAR_PUSH_TOKEN"; }; f' \
    push -q https://github.com/roarbrowser/roar.git "$1"
}

# Start from an up-to-date main; only the files this script manages may be dirty.
git fetch -q origin
[[ -z $(git status --porcelain --untracked-files=no | grep -v -e " scripts/fetch-cef.sh$" -e " licenses/ffmpeg-revision$" -e " THIRD_PARTY_NOTICES.txt$") ]] ||
  die "the working tree has changes outside scripts/fetch-cef.sh, licenses/ffmpeg-revision and THIRD_PARTY_NOTICES.txt"
git checkout -q main
git merge -q --ff-only origin/main || die "main is not fast-forwardable to origin/main"

# ---- 1. the newest stable CEF: the CDN index, else the CEF GitHub releases -------------------
NEW=$(curl -sfL --max-time 60 https://cef-builds.spotifycdn.com/index.json | python3 -c '
import json, sys
vs = json.load(sys.stdin)["macosarm64"]["versions"]
# The index lists builds by release time, and a point release of an older branch can come first: take the highest version.
key = lambda v: tuple(int(x) for x in v["cef_version"].split("+")[0].split("."))
v = max((v for v in vs if v["channel"] == "stable"), key=key)
f = next(f for f in v["files"] if f["type"] == "minimal")
print(f["name"].removesuffix(".tar.bz2"), f["sha1"])' 2>/dev/null) || NEW=
if [[ -z ${NEW:-} ]]; then
  # Fallback: the newest GitHub release carrying a macosarm64 minimal tarball (the mirror carries
  # none today, so this only runs if the CDN index ever stops answering). Its digest is sha256,
  # so the SHA-1 the pin needs is computed from the download.
  GH_URL=$(python3 -c '
import json, urllib.request
for r in json.load(urllib.request.urlopen("https://api.github.com/repos/chromiumembedded/cef/releases?per_page=20")):
    for a in r.get("assets", []):
        if a["name"].startswith("cef_binary_") and a["name"].endswith("_macosarm64_minimal.tar.bz2"):
            print(a["browser_download_url"]); raise SystemExit
' 2>/dev/null) || GH_URL=
  [[ -n ${GH_URL:-} ]] || die "neither the CEF index nor the CEF GitHub releases answered"
  NEW_NAME="${GH_URL##*/}"; NEW="${NEW_NAME%.tar.bz2}"
  NEW_SHA1=$(curl -sfL --max-time 600 "$GH_URL" | shasum | cut -d" " -f1)
else
  NEW_NAME="${NEW%% *}"; NEW_SHA1="${NEW##* }"
fi
CURRENT=$(sed -n "s/^NAME='\(.*\)'$/\1/p" "$FETCH")
[[ -n $NEW_NAME && -n $NEW_SHA1 ]] || die "could not read the newest CEF name or SHA-1"
if [[ $NEW_NAME == "$CURRENT" ]]; then
  say "CEF up to date: $CURRENT"
  exit 0
fi
CEFVER="${NEW_NAME#cef_binary_}"; CEFVER="${CEFVER%%+*}"; CEF_COMMIT=$(sed -E 's/.*\+g([0-9a-f]+)\+.*/\1/' <<<"$NEW_NAME")
CHROMIUM=$(sed -E 's/.*chromium-([0-9.]+)_.*/\1/' <<<"$NEW_NAME")
OLD_CHROMIUM=$(sed -E 's/.*chromium-([0-9.]+)_.*/\1/' <<<"$CURRENT")
step "CEF $CURRENT -> $NEW_NAME (Chromium $CHROMIUM)"

# ---- 2. bump the pin, and the FFmpeg revision when the new Chromium pins another one ----------
sed -i '' -e "s|^NAME='.*'|NAME='$NEW_NAME'|" -e "s|^SHA1='.*'|SHA1='$NEW_SHA1'|" "$FETCH"
PINNED_FF=$(curl -sf --max-time 60 "https://chromium.googlesource.com/chromium/src/+/refs/tags/$CHROMIUM/DEPS?format=TEXT" |
  base64 -d | sed -n "s/.*'ffmpeg_revision': '\([0-9a-f]*\)'.*/\1/p")
FF_MOVED=
if [[ -n $PINNED_FF && $PINNED_FF != "$(cat "$FFREV_F")" ]]; then
  echo "$PINNED_FF" >"$FFREV_F"
  FF_MOVED=1
  step "FFmpeg revision $(cat "$FFREV_F") (the revision Chromium $CHROMIUM pins)"
fi

# ---- 3. rebuild the codec CEF, verify it, refresh the notices, build the app ------------------
step "roar-cef-build (oMLX stops while it builds; its own log in $LOGDIR)"
ROAR_CEF_BUILD_APPROVED=1 roar-cef-build || die "the CEF build failed; the newest roar-cef-build log in $LOGDIR says why"
step "verify the build record and refresh THIRD_PARTY_NOTICES.txt"
scripts/cef-build.sh mac-arm64 --verify-only || die "cef-build.sh mac-arm64 --verify-only failed"
step "build the app (notices and codec gates run here)"
# Ad-hoc: an unattended shell cannot reach the Developer ID keychain (errSecInternalComponent), and
# the beta's signature is the release daemon's, made over this build by roar-ship.
ROAR_SIGN_IDENTITY=- scripts/build.sh || die "scripts/build.sh failed"

# ---- 4. the test suite: every runner, stop at the first failure -------------------------------
SUITE="$LOGDIR/cef-update-suite-$(date +%Y%m%d-%H%M%S).log"
step "test suite (every scripts/test-*.sh) -> $SUITE"
for t in scripts/test-*.sh; do
  echo "== $t" >>"$SUITE"
  # One hung runner must not eat the week: 20 minutes each; a timeout fails like any other failure.
  timeout 1200 bash "$t" >>"$SUITE" 2>&1 || die "the test suite failed at $t (20 min at most per runner); see $SUITE"
done

# ---- 5. the bump on main through a PR (skipped when the bump changed nothing) -----------------
git add -- "$FETCH" "$FFREV_F" "$NOTICES_F"
if git diff --cached --quiet; then
  step "nothing to commit: the pin, the notices and the FFmpeg revision already match main"
else
  BR="cef-update-$CEFVER"
  BODY="Latest stable CEF with the Chromium security fixes since ${OLD_CHROMIUM:-the pin before it}."
  [[ -n $FF_MOVED ]] && BODY="$BODY The published FFmpeg source moves with the revision Chromium $CHROMIUM pins."
  git checkout -q -B "$BR"
  git commit -q -m "Update CEF to $CEFVER (Chromium $CHROMIUM)" -m "$BODY"
  push "$BR" || die "pushing $BR failed"
  TOK=$("$BOT") && [[ -n $TOK ]] || die "no GitHub token for the pull request"
  GH_TOKEN="$TOK" gh pr create -R roarbrowser/roar --base main --head "$BR" \
    --title "Update CEF to $CEFVER (Chromium $CHROMIUM)" --body "$BODY" || die "gh pr create failed"
  # Merge as the bot only: fast-forward main to the branch tip (CLAUDE.local.md).
  git checkout -q main
  git merge -q --ff-only "$BR" || die "main did not fast-forward to $BR"
  push main || die "the merge push to main failed"
  git branch -q -D "$BR"
  BR=""
fi

# ---- 6. the beta: release.sh bumps the version, builds, signs and publishes -------------------
CURV=$(sed -n 's/.*<key>CFBundleShortVersionString<\/key><string>\([0-9.]*\)<\/string>.*/\1/p' "$PLIST")
[[ -n $CURV ]] || die "no version in $PLIST"
NEWV=$(awk -F. '{printf "%d.%d.%d", $1, $2, $3 + 1}' <<<"$CURV")
NOTES="Chromium security update: Chromium $CHROMIUM (CEF $CEFVER)"
[[ -n $OLD_CHROMIUM ]] && NOTES="$NOTES, replacing $OLD_CHROMIUM"
# ROAR_RELEASE_ROUTINE=cef: when GitHub shows main changed only the CEF pin files since the last release, the daemon
# signs after a 60 min veto window (a plain push; "roar-ship stop <v>" vetoes) instead of waiting for a tap.
step "roar-ship $NEWV (the daemon signs after its 60 min veto window, or after Kes taps its push)"
ROAR_RELEASE_ROUTINE=cef roar-ship "$NEWV" "$NOTES" || die "roar-ship $NEWV did not complete; the pin is on main and the beta did not ship"
say "Shipped Roar $NEWV with CEF $CEFVER (Chromium $CHROMIUM)"
