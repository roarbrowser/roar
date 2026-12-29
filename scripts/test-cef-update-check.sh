#!/usr/bin/env bash
# scripts/cef-update-check.sh in a throwaway repo with stand-ins for GitHub, the CEF index, the build and the release:
# its tokens come from gh-bot-token, a fresh one per call, and it never names a key file. Nothing real is touched.
set -euo pipefail
SRC="$(cd "$(dirname "$0")" && pwd)/cef-update-check.sh"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
export HOME="$T/home" CALLS="$T/calls"
mkdir -p "$HOME" "$T/bin"
REAL_GIT=$(command -v git)
fail() { echo "FAIL: $*"; cat "$T/out" 2>/dev/null; tail -20 "$HOME"/Library/Logs/Roar-cef/*.log 2>/dev/null; exit 1; }
stub() { printf '#!/bin/bash\n%s\n' "$2" >"$T/bin/$1"; chmod +x "$T/bin/$1"; }
stub gh-bot-token '[ ! -e "$NO_TOKEN" ] || { echo "no answer" >&2; exit 1; }; n=$(($(cat "$CALLS.n" 2>/dev/null || echo 0) + 1)); echo $n >"$CALLS.n"; echo "tok$n"'
stub gh 'echo "gh $GH_TOKEN $1 $2" >>"$CALLS"'
stub roar-cef-build 'echo build >>"$CALLS"'
stub roar-ship 'echo "ship $1 routine=$ROAR_RELEASE_ROUTINE" >>"$CALLS"'
stub timeout 'shift; exec "$@"'
stub curl 'case "$*" in *index.json*) cat "$INDEX" ;; *) echo "'"'"'ffmpeg_revision'"'"': '"'"'abc123'"'"'," | base64 ;; esac'
stub git 'if [ "$1" = push ]; then echo "push $3 $4" >>"$CALLS"; exec "$REAL_GIT" push -q origin "$4"; fi; exec "$REAL_GIT" "$@"'
export REAL_GIT INDEX="$T/index.json" NO_TOKEN="$T/no-token" PATH="$T/bin:$PATH"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_GLOBAL=/dev/null

name() { echo "cef_binary_$1+gabc+chromium-$1.1_macosarm64_minimal"; }
index() { printf '{"macosarm64":{"versions":[{"cef_version":"%s+gabc","channel":"stable","files":[{"type":"minimal","name":"%s.tar.bz2","sha1":"beef"}]}]}}' "$1" "$(name "$1")" >"$INDEX"; }
R="$T/repo"; mkdir -p "$R/scripts" "$R/licenses" "$R/resources"; cd "$R"
printf "NAME='%s'\nSHA1='dead'\n" "$(name 1.0.0)" >scripts/fetch-cef.sh
echo ff >licenses/ffmpeg-revision; echo notices >THIRD_PARTY_NOTICES.txt
echo '<key>CFBundleShortVersionString</key><string>1.2.3</string>' >resources/Info.plist.in
for s in cef-build.sh build.sh test-x.sh; do printf '#!/bin/bash\n' >"scripts/$s"; chmod +x "scripts/$s"; done
cp "$SRC" scripts/cef-update-check.sh
git init -q -b main . && git add -A && git commit -q -m start
git init -q --bare "$T/origin.git"; git remote add origin "$T/origin.git"; "$REAL_GIT" push -q origin main
run() { : >"$CALLS"; rm -f "$CALLS.n"; rc=0; bash scripts/cef-update-check.sh >"$T/out" || rc=$?; }

index 1.0.0; run
[[ $rc == 0 && $(cat "$T/out") == "CEF up to date: $(name 1.0.0)" && ! -s $CALLS ]] || fail "current pin: one line and nothing done"

touch "$NO_TOKEN"; index 2.0.0; run
[[ $rc == 1 && $(cat "$T/out") == "cef-update-check: gh-bot-token gives no GitHub token"* && ! -s $CALLS ]] || fail "no token: stops before the build"
rm "$NO_TOKEN"

run
[[ $rc == 0 && $(cat "$T/out") == "Shipped Roar 1.2.4 with CEF 2.0.0"* ]] || fail "a new CEF ships"
want="build
push https://x-access-token:tok2@github.com/roarbrowser/roar.git cef-update-2.0.0
gh tok3 pr create
push https://x-access-token:tok4@github.com/roarbrowser/roar.git main
ship 1.2.4 routine=cef"
[[ $(cat "$CALLS") == "$want" ]] || { cat "$CALLS"; fail "each push and the PR get a fresh token"; }
grep -q "$(name 2.0.0)" <("$REAL_GIT" -C "$T/origin.git" show main:scripts/fetch-cef.sh) || fail "the new pin is on main"
! grep -q "roarbrowser-bot/" "$SRC" || fail "the script names the bot's key folder"
! grep -rq "tok[0-9]" "$T/out" "$HOME/Library/Logs/Roar-cef" || fail "a token reached the output or the log"
echo "test-cef-update-check: ok"
