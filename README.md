<p align="center">
  <img src="resources/lion.svg" alt="Roar logo" width="120">
</p>

<h1 align="center">Roar</h1>

<p align="center"><strong>A Mac browser your coding agent shares with you.</strong></p>

<p align="center">
  It works in your logged-in tabs, in front of you, asks before it acts, and stops when you click.
  <br>Free and open source (MIT). Works with Claude Code, Codex, Cursor and any other MCP client.
</p>

<p align="center">
  <a href="https://github.com/roarbrowser/roar/releases/latest"><b>Download for Mac</b></a> (Apple Silicon, signed and notarized)
  &nbsp;·&nbsp; <a href="https://roarbrowser.app/">Website</a>
</p>

<p align="center">
  <a href="https://roarbrowser.app/media/roar-hero.mp4"><img src="docs/media/roar-hero.jpg" alt="A real recording: an agent opens pages in a Roar tab group, asks a question in the sidebar, and is cut off by one click" width="760"></a>
  <br><sub>A real recording, not a mock: Roar driven through its MCP server (a script sent the agent's calls). It asks before acting, and one click on the sidebar dot cuts it off.</sub>
</p>

## What it is

Roar is a Chromium browser for Mac with an MCP server built in. Connect the coding agent you already use, and it works in your real browser instead of a separate automation Chrome:

- **Your logins, your tabs.** Pages your agent opens appear as normal sidebar tabs, in one named group per task, with an Agent frame. Watch, take over or close them.
- **Each agent sees only its own pages** plus your tabs. With several agents connected, none can list or touch another's pages.
- **Spaces closed to agents.** One click on a space's sidebar dot closes it to agents. This is enforced inside the browser's target discovery, not just in the MCP server, and agents already attached are detached. Ghost (incognito) tabs are always hidden from agents.
- **It can ask you.** `ask_user` shows buttons in the sidebar and returns your click to the agent; `notify_user` posts a card when it's done or blocked, with a Dock badge.
- **Your Claude Code sessions in the sidebar** (optional): reply, answer 1/2/3, or send the current tab to a session.

And it's a full browser: spaces with their own logins, a vertical sidebar, split view, a command bar, Chrome extensions with uBlock Origin Lite built in, and one-step import from Arc, Chrome, Safari, Firefox, Edge or Dia.

## Why

I kept giving agents a separate automation Chrome, logging in again, and losing track of what they had open. Tools that attach to your whole Chrome let the agent see every tab. I wanted the agent in my browser, in tabs I can watch, kept out of the places I choose, and stoppable with one click.

## Install

Needs macOS 13 or later on Apple Silicon. No Node.js.

1. **Download** the latest `Roar-<version>.dmg` from [Releases](https://github.com/roarbrowser/roar/releases/latest), open it and drag Roar to Applications. Or:

   ```bash
   brew install --cask roarbrowser/tap/roar
   ```

2. **Open it.** Roar is signed with a Developer ID and notarized, so macOS asks once. Click **Open**. On first launch it offers to bring over your Arc spaces and pinned tabs.
3. **Connect your agent.** Roar's welcome page has a **Connect** button for Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Codex, Gemini CLI, opencode and others. Or by hand:

   ```bash
   claude mcp add --scope user roar -- /Applications/Roar.app/Contents/Resources/roar-mcp   # Claude Code
   codex mcp add roar -- /Applications/Roar.app/Contents/Resources/roar-mcp                 # Codex
   ```

   Cursor, Claude Desktop, Windsurf and most others: `{ "mcpServers": { "roar": { "command": "/Applications/Roar.app/Contents/Resources/roar-mcp" } } }`

4. **Try it:** `Open github.com/notifications in Roar and list what needs me.`

**Intel Macs:** Intel builds stopped at 1.7.3: [`Roar-1.7.3-intel.dmg`](https://github.com/roarbrowser/roar/releases/tag/v1.7.3). It doesn't get the newer features.

**Updates:** Roar updates itself with one tested stable release a week (Mondays). For new builds most days, turn on **Settings > Advanced > Get beta updates**; turn it off to go back to the weekly release once it passes the build you have. Beta builds are the [pre-releases](https://github.com/roarbrowser/roar/releases). On Windows the switch applies the next time Roar starts.

**Windows (unsigned preview, x64):** `Roar-windows-x64-setup.exe` or the portable `Roar-windows-x64.zip` from [Releases](https://github.com/roarbrowser/roar/releases/latest). It isn't code-signed yet, so SmartScreen warns before it runs. Windows uses stock CEF: no per-space agent blocking, no H.264, and agents stay off until you turn them on in Settings.

More: [every agent integration and domain limits](docs/agents.md) · [all features, shortcuts and uninstall](docs/features.md)

## Coming from Arc?

The Browser Company [put Arc in maintenance mode in May 2025](https://browsercompany.substack.com/p/letter-to-arc-members-2025). Roar is MIT licensed, so the code stays open: if I ever stop, anyone can fork it. Your spaces and pinned tabs come over on first launch.

| In Arc | In Roar |
|---|---|
| Spaces with their own profiles | Spaces, each with its own logins (⌃1–⌃9) |
| Pinned tabs and folders | Pinned tabs and pinned groups, nested folders included |
| Tabs that archive themselves | The same, after 6h, 12h, 1 day or 1 week |
| Split view | Split view (⌘\\), or drag one tab onto another; ⌥⌘-click two links to open both side by side |
| Command bar | Command bar (⌘T), including the text of pages you've read |

## Network & privacy

Roar has no account and no server of its own. What it sends, in short:

- **One anonymous install/update event (on by default).** So the project can tell new installs from updates, Roar sends one event to the project's self-hosted Umami (`analytics.rosslanemgmt.com`) when a new profile is set up and one after each update. It holds only the event name (`first_seen` or `update`), Roar's version, the system (`mac` or `windows`) and the chip type. A Mac its owner marks as their own (`defaults write com.roarbrowser.roar ownerDevice -bool YES`, so the project's counts can leave out the maintainer's Macs) also sends `owner: true`. No install id, no account, nothing about your browsing. The first one waits until you finish or close the welcome page, so you can turn it off first: Settings > Privacy, or the welcome page.
- **Updates** come from GitHub (Sparkle reads `appcast.xml` from this repo's `gh-pages` branch), which sees your IP address like any download.
- **Agents you connect** can see and act on pages in the spaces you allow, signed in as you, and what they read goes to their AI provider. Ghost tabs are hidden from them. On a Mac the agent port refuses clients without this launch's token.
- **Search, AI providers you set up, Gmail/Outlook unread counts, the GitHub PR folder** and Chromium's own background services make their own requests.

The full list of every connection, from reading the source: [docs/network-and-privacy.md](docs/network-and-privacy.md). The website counts visits with cookieless analytics.

## Build from source

```bash
./scripts/build.sh                       # fetches CEF into third_party/, builds, signs (Developer ID or Apple Development if present, else ad-hoc)
open build/src/Release/Roar.app
./scripts/update-cef.sh                  # move to the newest stable CEF/Chromium and rebuild (--check to only report)
```

Needs macOS, Xcode, `cmake` and `ninja`. `ROAR_CDP_PORT` (default `9222`) sets the DevTools port; `ROAR_DATA_DIR` (default `~/Library/Application Support/Roar`) the profile folder. The stock CEF that `build.sh` fetches has no H.264/AAC; `scripts/build-cef-codecs.sh` builds one that does (see [docs/cef-builds.md](docs/cef-builds.md) and [known limits](docs/features.md#known-limits)).

Issues and pull requests are welcome. Tell me what broke: [open an issue](https://github.com/roarbrowser/roar/issues).

## Source code for open-source components

Roar bundles FFmpeg (LGPL-2.1, built into the CEF framework), uBlock Origin Lite (GPLv3), and in
`roar-mcp` the Bun runtime with JavaScriptCore (LGPL-2) and TinyCC (LGPL-2.1). The written offer in the
notices covers these and the complete CEF/Chromium source of each release.
Each [GitHub release](https://github.com/roarbrowser/roar/releases) attaches the exact source
for that version: `ffmpeg-<rev>.tar.gz`, `uBOL-home-<version>.tar.gz`, the uBO Lite zip and
`roar-cef-patches.tar.gz`. For `roar-mcp` the offer is the complete source (the `mcp/` directory at the release's git tag, MIT), the exact Bun version and the build command, so it can be rebuilt against a modified Bun or JavaScriptCore. For at least three years after a version's release, the source is
also available on request from roarbrowser@gmail.com at no more than the cost of distribution.
The full notices and this written offer ship in `Roar.app/Contents/Resources/THIRD_PARTY_NOTICES.txt`.
Roar 0.37.14 is no longer offered for download, but its written offer still runs: its source (the `v0.37.14` tree, its CEF patches and FFmpeg revision) is kept and sent on request. For its complete notices, see [legal/roar-0.37.14-notices-supplement.md](legal/roar-0.37.14-notices-supplement.md).

## License

Roar is released under the [MIT License](LICENSE). Chrome, Google, Arc, Dia, Safari, Apple, macOS, Claude, Anthropic, Cursor, Codex, ChatGPT, OpenAI, Ollama, uBlock Origin and other product names are trademarks of their owners;
Roar is not affiliated with or endorsed by them and names them only to say what it works with. The build fetches third-party code
that keeps its own license, including [CEF](https://bitbucket.org/chromiumembedded/cef)/Chromium (BSD and others),
FFmpeg (LGPL-2.1), [uBlock Origin Lite](https://github.com/uBlockOrigin/uBOL-home) (GPLv3), and
Bun/JavaScriptCore (MIT/LGPL-2) in roar-mcp; see THIRD_PARTY_NOTICES.txt.
