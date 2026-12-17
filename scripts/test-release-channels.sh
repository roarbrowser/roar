#!/usr/bin/env bash
# Release channels (README "Updates"), offline: scripts/appcast.py on a copy of the real feed, and
# scripts/promote-stable.sh end to end against a local gh-pages remote with a stub gh. No network, no keys.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
fail=0; check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
A="python3 $root/scripts/appcast.py"
day() { LC_ALL=C date -u -r $(( $(date +%s) - $1 * 3600 )) '+%a, %d %b %Y %H:%M:%S +0000'; }
item() {  # version build hours-ago notes [stable]
  cat <<XML
    <item>
      <title>$1</title>
      <pubDate>$(day "$3")</pubDate>$([[ ${5:-} == stable ]] || printf '\n      <sparkle:channel>beta</sparkle:channel>')
      <sparkle:version>$2</sparkle:version>
      <sparkle:shortVersionString>$1</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <description><![CDATA[$4]]></description>
      <enclosure url="https://github.com/roarbrowser/roar/releases/download/v$1/Roar-$1.dmg" type="application/octet-stream" sparkle:edSignature="sig$1" length="100"/>
    </item>
XML
}

# --- appcast.py on the real feed ---
feed="$t/appcast.xml"; cp "$root/appcast.xml" "$feed"
top="$($A stable "$feed")"
# The real feed carries beta items too (release.sh appends them); the historical shape the add, notes
# and promote half below wants is a stable-only feed. One python pass reads both expectations out of
# the real feed and writes the stripped copy.
item 99.0.0 990000 48 "- First fix
- Second <fix> & more" >"$t/i1"; item 99.0.1 990001 30 "Notes with ]]]]><![CDATA[> inside" >"$t/i2"; item 99.0.2 990002 2 "Newest" >"$t/i3"
python3 - "$root/appcast.xml" "$t/stable.xml" "$t/laststable" "$t/betaw" <<'PY'
import re, sys
t = open(sys.argv[1]).read()
its = [m.group(0) for m in re.finditer(r"[ \t]*<item>.*?</item>[ \t]*\n?", t, re.S)]
title = lambda i: re.search(r"<title>(.*?)</title>", i).group(1)
build = lambda i: re.search(r"<sparkle:version>(.*?)</sparkle:version>", i).group(1)
stable = [i for i in its if "<sparkle:channel>" not in i]
betas = [i for i in its if "<sparkle:channel>" in i]
out, last = [], 0
for m in re.finditer(r"[ \t]*<item>.*?</item>[ \t]*\n?", t, re.S):
    if "<sparkle:channel>" in m.group(0):
        out.append(t[last:m.start()]); last = m.end()
out.append(t[last:])
open(sys.argv[2], "w").write("".join(out))
open(sys.argv[3], "w").write(f"{title(stable[-1])} {build(stable[-1])}\n")
open(sys.argv[4], "w").write(" ".join(title(i) for i in reversed(betas)) + "\n")
PY
laststable="$(cat "$t/laststable")"; betaw="$(cat "$t/betaw")"
check "stable: the real feed's newest stable item ($top)" '[[ $top == "$laststable" ]]'
check "betas: the real feed's beta items, newest first" '[[ "$($A betas "$feed" | cut -d" " -f1 | tr "\n" " ")" == "$betaw " ]]'
feed="$t/stable.xml"; cp "$feed" "$t/before.xml"
for i in 1 2 3; do $A add "$feed" "$t/i$i"; done
check "add: items appended before </channel>, nothing else changed" '! diff "$t/before.xml" "$feed" | grep -q "^<" && [[ "$(tail -2 "$feed" | tr -d " \n")" == "</channel></rss>" ]]'
check "add: refuses a version already there" '! $A add "$feed" "$t/i2" 2>/dev/null'
check "add: still parses as XML" 'python3 -c "import xml.dom.minidom,sys; xml.dom.minidom.parse(sys.argv[1])" "$feed"'
b="$($A betas "$feed" | cut -d" " -f1 | tr "\n" " ")"
check "betas: newest first ($b)" '[[ $b == "99.0.2 99.0.1 99.0.0 " ]]'
check "stable: betas don't count" '[[ "$($A stable "$feed")" == "$top" ]]'
sb="$(cut -d" " -f2 <<<"$top")"
$A notes "$feed" "$sb" 990001 html >"$t/n.html"; $A notes "$feed" "$sb" 990001 md >"$t/n.md"
check "notes: the betas up to the promoted one, newest first" 'grep -q "^<h3>99.0.1</h3>" "$t/n.html" && [[ $(grep -c "<h3>" "$t/n.html") == 2 ]] && ! grep -q 99.0.2 "$t/n.html"'
check "notes: \"- \" lines become a list, text escaped" 'grep -qF "<ul><li>First fix</li><li>Second &lt;fix&gt; &amp; more</li></ul>" "$t/n.html"'
check "notes: CDATA escape undone" 'grep -qF "Notes with ]]> inside" "$t/n.md"'
$A promote "$feed" 99.0.1 "$t/n.html"
check "promote: the item loses its channel" '[[ "$($A stable "$feed" | cut -d" " -f1)" == 99.0.1 ]] && [[ "$($A betas "$feed" | cut -d" " -f1 | tr "\n" " ")" == "99.0.2 99.0.0 " ]]'
check "promote: the item gets the weekly notes, still valid XML" 'grep -qF "<description><![CDATA[<h3>99.0.1</h3>" "$feed" && python3 -c "import xml.dom.minidom,sys; xml.dom.minidom.parse(sys.argv[1])" "$feed"'
check "promote: refuses a stable item" '! $A promote "$feed" 99.0.1 "$t/n.html" 2>/dev/null'

# --- the app, release.sh, windows.yml and the promotion agree on feeds ---
check "Mac app reads the gh-pages feed" 'grep -qF "<key>SUFeedURL</key><string>https://raw.githubusercontent.com/roarbrowser/roar/gh-pages/appcast.xml</string>" "$root/resources/Info.plist.in"'
check "Mac app allows the beta channel only with the switch" 'grep -q "beta_updates ? \[NSSet setWithObject:@\"beta\"\]" "$root/src/mac/platform.mm"'
check "Windows app knows both feeds" 'grep -qF "gh-pages/appcast-windows-\${ROAR_ARCH}-beta.xml" "$root/src/win/CMakeLists.txt" && grep -q "ROAR_APPCAST_BETA : ROAR_APPCAST" "$root/src/win/platform.cc"'
check "release.sh writes beta items and pre-releases" 'grep -qF "<sparkle:channel>beta</sparkle:channel>" "$root/scripts/release.sh" && grep -q "^gh release create .* --prerelease$" "$root/scripts/release.sh"'
check "windows.yml writes only the beta feed" 'grep -q "windows-appcast.sh .* beta)" "$root/.github/workflows/windows.yml"'
(cd "$t" && touch Roar-windows-x64-setup.exe && bash "$root/scripts/windows-appcast.sh" v1.2.3 x64 10203 Roar-windows-x64-setup.exe s roarbrowser/roar beta >/dev/null)
check "windows-appcast.sh beta: its own feed file" '[[ -f $t/appcast-windows-x64-beta.xml && ! -f $t/appcast-windows-x64.xml ]] && grep -q "x64, beta" "$t/appcast-windows-x64-beta.xml"'

# --- promote-stable.sh end to end: local origin with gh-pages, stub gh ---
o="$t/origin.git" w="$t/work"
git init -q --bare "$o"
git init -q -b main "$w"; mkdir -p "$w/scripts"; cp "$root/scripts/"{appcast.py,promote-stable.sh,windows-appcast.sh} "$w/scripts/"
git -C "$w" add -A; git -C "$w" -c user.name=t -c user.email=t@t commit -qm main; git -C "$w" remote add origin "$o"; git -C "$w" push -q origin main
p="$t/pages"; git init -q -b gh-pages "$p"
{ sed -n '1,/<title>Roar<\/title>/p' "$root/appcast.xml"
  item 1.0.0 10000 200 "Old stable" stable; item 1.0.1 10001 72 "- Beta one"; item 1.0.2 10002 48 "Beta two"
  item 1.0.3 10003 30 "Pulled one"; item 1.0.4 10004 2 "Too new"
  printf '  </channel>\n</rss>\n'; } >"$p/appcast.xml"
git -C "$p" add -A; git -C "$p" -c user.name=t -c user.email=t@t commit -qm feed; git -C "$p" push -q "$o" gh-pages
mkdir "$t/bin"; cat >"$t/bin/gh" <<'GH'
#!/usr/bin/env bash
# Stub gh: releases v1.0.x with a DMG; v1.0.3 marked [no-promote]; edits are logged.
echo "$*" >>"$GH_LOG"
q=; args=("$@"); for ((i = 0; i < ${#args[@]}; i++)); do [[ ${args[i]} == -q ]] && q=${args[i+1]}; done
out() { if [[ -n $q ]]; then jq -r "$q" <<<"$1"; else echo "$1"; fi; }
case "$1 $2" in
  "release view") v=${3#v}; body="Notes for $v"; [[ $v == 1.0.3 ]] && body="Bad [no-promote]"
    out "{\"isDraft\":false,\"body\":\"$body\\n\\nBeta release: blah\\n\\nRoar-$v.dmg is for Apple Silicon Macs.\",\"assets\":[{\"name\":\"Roar-$v.dmg\"}]}" ;;
  "release edit") ;;
  *) echo "stub gh: unexpected $*" >&2; exit 1 ;;
esac
GH
chmod +x "$t/bin/gh"
export GH_LOG="$t/gh.log" WINDOWS_PAUSED=1
dry="$(cd "$w" && PATH="$t/bin:$PATH" DRY_RUN=1 bash scripts/promote-stable.sh 2>&1)"
check "dry run: skips the too-new and [no-promote] betas, picks 1.0.2" '[[ $dry == *"skip 1.0.4: only 2 h old"* && $dry == *"skip 1.0.3: marked [no-promote]"* && $dry == *"Promoting 1.0.2"* ]]'
check "dry run: weekly notes cover 1.0.2 and 1.0.1, nothing pushed or edited" '[[ $dry == *"**1.0.2**"*"**1.0.1**"* && $dry == *"Roar-1.0.2.dmg is for"* ]] && ! grep -q "release edit" "$GH_LOG" && [[ "$(git -C "$o" rev-parse gh-pages)" == "$(git -C "$p" rev-parse HEAD)" ]]'
(cd "$w" && PATH="$t/bin:$PATH" bash scripts/promote-stable.sh >"$t/run.log" 2>&1) || { echo "FAIL promotion run:"; cat "$t/run.log"; fail=1; }
git -C "$o" show gh-pages:appcast.xml >"$t/after.xml"
check "promotion: 1.0.2 stable on gh-pages, 1.0.3/1.0.4 still beta" '[[ "$($A stable "$t/after.xml")" == "1.0.2 10002" && "$($A betas "$t/after.xml" | cut -d" " -f1 | tr "\n" " ")" == "1.0.4 1.0.3 1.0.1 " ]]'
check "promotion: release made stable and latest" 'grep -q "release edit v1.0.2 .*--prerelease=false --latest" "$GH_LOG"'
check "promotion: commit as roarbrowser" '[[ "$(git -C "$o" log -1 --format="%an %s" gh-pages)" == "roarbrowser Promote 1.0.2 to stable" ]]'
again="$(cd "$w" && PATH="$t/bin:$PATH" bash scripts/promote-stable.sh 2>&1)"
check "next run: nothing newer and old enough (1.0.3 held, 1.0.4 too new)" '[[ $again == *"Nothing to promote"* ]]'
forced="$(cd "$w" && PATH="$t/bin:$PATH" VERSION=1.0.4 DRY_RUN=1 bash scripts/promote-stable.sh 2>&1)"
check "VERSION=1.0.4 skips the age check" '[[ $forced == *"Promoting 1.0.4"* ]]'
check "VERSION of a held beta fails" '! (cd "$w" && PATH="$t/bin:$PATH" VERSION=1.0.3 DRY_RUN=1 bash scripts/promote-stable.sh >/dev/null 2>&1)'
exit $fail
