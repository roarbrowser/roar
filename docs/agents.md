# Roar for agents: the full guide

The [README](https://github.com/roarbrowser/roar) covers install and the basics. This page has the rest: every agent integration, manual setup for less common clients, and the domain limits.

## Built for agents

Your agent, not ours. The bundled MCP server (`roar-mcp`, built on
[chrome-devtools-mcp](https://github.com/ChromeDevTools/chrome-devtools-mcp)) lets it open
pages, read them, click, fill forms, run scripts and take screenshots, and starts Roar if
needed. Settings > "Your AI agent drives Roar" picks where it works: this window, so you
watch (the default), or a hidden headless Roar with its own profile (`~/.roar-headless`,
port 9444) started on demand.

- **Agents can reach you.** Two extra tools put cards in the sidebar: `notify_user` (info,
  done, or needs-you, with an optional Open link) and `ask_user`, which shows buttons and hands
  your click back to the agent. Needs-you cards also raise a macOS notification and a Dock
  badge while Roar is in the background. Cards last for the session.
- **Your Claude Code sessions, live in the sidebar.** Turn on Settings > "Show my Claude Code
  sessions in the sidebar" (it adds a hook to `~/.claude/settings.json`). Every session shows its
  project, what it's doing and whether it needs you; click one running in tmux to open
  it in its own tab, as a chat or the live terminal, and reply, answer a prompt with 1/2/3, or
  press Esc or ⌃C. Others jump to their window. **Send tab** in that view sends a tab to the
  session's prompt (never ghost tabs); **Side by side** splits it beside your last web page. **New** starts a session in any folder. The hook reports the
  prompt, tool and state, never the conversation.
- **OpenCode too, even on another computer.** Connect OpenCode in Settings > Agents and each terminal reports its sessions, also with `opencode --server`. Other sessions running on that server show as watch-only rows while a terminal is open. Chat view reads them too, on request, and keeps nothing on disk. Add that server in Settings > Model chat and Ask uses its model: with no tools by default, enforced by the server, or as its agent under the server's own permission rules, with approvals shown in the chat. With more than one service listed, the AI section groups them under a heading each.
- **Hermes Agent, on any computer.** Add its dashboard address in Settings > Agents, pick the space signed in to it, and every live chat across its profiles (one mid-turn right now, as Hermes's own apps count it) shows in the sidebar, whatever started it, along with the running and waiting cards on its kanban board (since 1.19.0), in the same words and order as Hermes's own apps: Needs you first, then the latest move. Ended or answered chats drop off, and API calls (Roar's own tab naming among them) never show. When a Hermes API server answers one of Roar's own one-off calls (naming tabs with AI), Roar ends and hides the session that call made (the API server's `PATCH /api/sessions/<id>`, beside `/v1`; a reverse proxy in front of it has to pass that path to the API server too). Rows are watch-only: one click opens that chat in the dashboard. Roar reads the session list with that space's sign-in, so there is no key to store, and keeps titles and status only, never the conversation. Start a Hermes terminal from the AI section's terminal button when Hermes is connected.
- **opencode through a Hermit service.** Add the service's address and password in Settings > Agents (Roar signs in as `hermit`; the password stays in your Keychain). Its opencode sessions that are running, waiting on an approval or a question, or just made show in the sidebar, with the tool each one is using, along with the running and waiting cards on its board, in the same order as Hermes rows: Needs you first, then the latest move. Roar follows opencode's event stream through the service, so a new session or a finished turn shows within seconds. An ended, archived or deleted session drops off. A click opens that session in Ask (a card opens its worker session), through an OpenCode chat server at the service's `/oc` address, which Roar adds to Chat models if none is there. Such a server signs in with the same password.
- **A badge for your agents.** Roar counts agent sessions and hours on this computer, ranks you from Cub to Apex Lion, and makes a card to share: **Settings > Agents > Agent badge**. Savanna has a **Share** button too. Both give you a PNG and an animated GIF with Roar's name on them, made on your computer, and nothing is sent anywhere until you post it. Counts are numbers and session ids in `agent-stats.json`, never prompts or titles.
- **Slash commands in the reply box.** Type `/` in a session window's chat or terminal reply
  box to list the tool's built-in commands plus your own and the project's commands and skills;
  pick with the arrow keys and Tab or Enter.
- **Cards that mean it.** A done card shows the start of the agent's final reply. Needs-you
  cards appear for a permission prompt or a question, not for a session that is just idle.
- **Agent pages are real tabs.** `new_page` opens a tab in your active space's sidebar,
  not a stray window, so you can watch, take over, or close what the agent is doing.
- **Agents per profile.** Right-click a space (or use Settings) to allow or block agents in
  it. Blocked spaces and ghost tabs are hidden from CDP entirely, so agents can't list or
  attach to them, and blocking a space disconnects agents already attached to its tabs; with
  several spaces allowed, the agent asks you which to use (or calls `use_profile`), and its new
  pages open there.
  Mac only for now: Windows ships stock CEF, which can't hide a space or require a token. There,
  agents stay off until you turn them on in Settings, and then they reach every space.
- **One click to cut it off.** The dot under the settings icon shows whether agents can
  reach the current space (hover for the port, connected agents and allowed spaces); click
  it to allow or block agents in this space. Settings > "Allow agents to connect" closes
  the CDP port entirely, without restarting.
- **Chromium-compatible.** Roar is built on Chromium, so sites that support Chrome generally
  work in Roar too. Use it on sites whose terms allow automated access.
- **Also scriptable:** AppleScript (`open url`, `execute javascript`, `get URL of every tab`)
  and raw CDP on `127.0.0.1:9222` (extra instances start at 9333).

## Other browser tools

Playwright MCP, Chrome DevTools MCP, browser-use, chrome-cdp-skill and browserclaw can drive Roar over CDP too. Tested setup, versions and limits: [roarbrowser.app/tools.html](https://roarbrowser.app/tools.html).

## Manual setup for more clients

opencode (`~/.config/opencode/opencode.json`): `{ "mcp": { "roar": { "type": "local", "command": ["/Applications/Roar.app/Contents/Resources/roar-mcp"], "enabled": true } } }`

Hermes Agent (`~/.hermes/config.yaml`), which doesn't read MCP server instructions, so Connect also adds a "Browser (Roar)" section to an existing `~/.hermes/SOUL.md`:

```yaml
mcp_servers:
  roar:
    command: "/Applications/Roar.app/Contents/Resources/roar-mcp"
    args: []
    enabled: true
```

To keep an agent on certain sites, set these in the server's environment (for example `claude mcp add -e ROAR_MCP_ALLOWED_DOMAINS="github.com,*.example.com" …`):

- `ROAR_MCP_ALLOWED_DOMAINS`: the only sites its pages may open (`example.com`, `*.example.com`, `https://example.com/docs`, `localhost:8080`).
- `ROAR_MCP_BLOCKED_DOMAINS`: sites they may never open (ignored when an allow list is set).
- `ROAR_MCP_BLOCK_IPS=1`: no IP-address URLs.

Roar refuses blocked URLs, stops a navigation to one while the agent acts and resets the page, and won't let the agent work on a page that shows one. It applies to the main page only, not to images, scripts or frames, so it keeps an agent on task but is not a sandbox.
