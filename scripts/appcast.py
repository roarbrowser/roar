#!/usr/bin/env python3
"""Edits Roar's Mac Sparkle feed (appcast.xml on the gh-pages branch) for the beta/stable channels.

Every release goes in as a beta item (<sparkle:channel>beta</sparkle:channel>, scripts/release.sh). The weekly
promotion (.github/workflows/promote-stable.yml) drops the channel from one of them, which makes it stable for
everyone, and gives it the notes of every beta since the last stable. Sparkle offers items without a channel to
all installs and beta items only to those whose Settings > Get beta updates is on (allowedChannelsForUpdater).

Text edits only, so the rest of the feed (and its history) stays byte for byte as it was.

  appcast.py add <feed> <item file>               append an <item> (refuses a version the feed already has)
  appcast.py betas <feed>                         beta items, newest first: <version> <build> <pubDate epoch>
  appcast.py stable <feed>                        the newest stable item: <version> <build> (nothing if none)
  appcast.py notes <feed> <after build> <to build> html|md
                                                  notes of every item after one build up to another, newest first
  appcast.py promote <feed> <version> <notes html file>
                                                  make that beta item stable, with these notes
"""
import email.utils
import html
import re
import sys

ITEM = re.compile(r"[ \t]*<item>.*?</item>[ \t]*\n?", re.S)
CHANNEL = re.compile(r"[ \t]*<sparkle:channel>beta</sparkle:channel>[ \t]*\n?")
DESC = re.compile(r"<description><!\[CDATA\[(.*?)\]\]></description>", re.S)


def field(item, name):
    m = re.search(rf"<{name}>(.*?)</{name}>", item, re.S)
    return m.group(1).strip() if m else ""


def items(text):
    out = []
    for m in ITEM.finditer(text):
        it = m.group(0)
        build = field(it, "sparkle:version")
        out.append({
            "span": m.span(),
            "text": it,
            "version": field(it, "sparkle:shortVersionString"),
            "build": int(build) if build.isdigit() else 0,
            "beta": bool(CHANNEL.search(it)),
            "date": field(it, "pubDate"),
        })
    return out


def notes_of(it):
    m = DESC.search(it["text"])
    # Undo release.sh's "]]>" escape inside CDATA (]]]]><![CDATA[>).
    return m.group(1).replace("]]]]><![CDATA[>", "]]>").strip() if m else ""


def cdata(text):
    return "<![CDATA[" + text.replace("]]>", "]]]]><![CDATA[>") + "]]>"


def epoch(date):
    try:
        return int(email.utils.parsedate_to_datetime(date).timestamp())
    except (TypeError, ValueError):
        return 0


def html_notes(text):
    # Release notes are plain text, often "- " lines; Sparkle shows the description as HTML.
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    if lines and all(l.startswith(("- ", "* ")) for l in lines):
        return "<ul>" + "".join(f"<li>{html.escape(l[2:])}</li>" for l in lines) + "</ul>"
    return "<p>" + "<br>".join(html.escape(l) for l in lines) + "</p>"


def main(argv):
    if len(argv) < 3:
        sys.exit(__doc__)
    cmd, feed = argv[1], argv[2]
    text = open(feed, encoding="utf-8").read()
    all_items = items(text)

    if cmd == "add":
        item = open(argv[3], encoding="utf-8").read().rstrip("\n") + "\n"
        version = field(item, "sparkle:shortVersionString")
        if not version or any(i["version"] == version for i in all_items):
            sys.exit(f"appcast.py: {feed} already has an item for {version or '(no version)'}; not adding another")
        end = text.rindex("</channel>")
        line_start = text.rindex("\n", 0, end) + 1
        open(feed, "w", encoding="utf-8").write(text[:line_start] + item + text[line_start:])
    elif cmd == "betas":
        for i in sorted((i for i in all_items if i["beta"]), key=lambda i: -i["build"]):
            print(i["version"], i["build"], epoch(i["date"]))
    elif cmd == "stable":
        stable = [i for i in all_items if not i["beta"]]
        if stable:
            top = max(stable, key=lambda i: i["build"])
            print(top["version"], top["build"])
    elif cmd == "notes":
        after, upto, fmt = int(argv[3]), int(argv[4]), argv[5]
        picked = sorted((i for i in all_items if after < i["build"] <= upto), key=lambda i: -i["build"])
        for i in picked:
            n = notes_of(i)
            if not n:
                continue
            if fmt == "html":
                print(f"<h3>{html.escape(i['version'])}</h3>{html_notes(n)}")
            else:
                print(f"**{i['version']}**\n\n{n}\n")
    elif cmd == "promote":
        version, notes = argv[3], open(argv[4], encoding="utf-8").read().strip()
        match = [i for i in all_items if i["version"] == version]
        if not match:
            sys.exit(f"appcast.py: {feed} has no item for {version}")
        it = match[0]
        if not it["beta"]:
            sys.exit(f"appcast.py: {version} is already stable in {feed}")
        new = CHANNEL.sub("", it["text"], count=1)
        if notes:
            if DESC.search(new):
                new = re.sub(r"<description>.*?</description>", lambda _: f"<description>{cdata(notes)}</description>", new, count=1, flags=re.S)
            else:
                new = new.replace("</sparkle:minimumSystemVersion>\n", f"</sparkle:minimumSystemVersion>\n      <description>{cdata(notes)}</description>\n", 1)
        a, b = it["span"]
        open(feed, "w", encoding="utf-8").write(text[:a] + new + text[b:])
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv)
