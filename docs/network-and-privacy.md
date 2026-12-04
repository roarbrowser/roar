# Network & privacy: every connection Roar makes

A summary is in the [README](https://github.com/roarbrowser/roar#network--privacy). This is the full list.

Roar has no account or server of its own. Apart from the one anonymous install count below, its code
sends no analytics. Update checks and downloads go to GitHub, which sees your IP address under GitHub's
privacy statement; the project sees only aggregate download counts. These are the connections Roar's own
code makes that we know of (Chromium's are below):

- **Install count (on by default; turn it off in Settings > Privacy or on the welcome page):** so the
  project can tell new installs from updates (Roar's own updates download the same release files), Roar
  sends one event to the project's self-hosted Umami (`analytics.rosslanemgmt.com`, the same analytics
  as roarbrowser.app) when a new profile is set up and one after each update. Each event holds only its
  name (`first_seen` or `update`), Roar's version (for an update also the version before), the system
  (`mac` or `windows`) and the chip type (`arm64` or `x64`). There is no install id or any other
  identifier, no account and nothing about your pages or browsing; a local note of the last version
  counted keeps it to once per version. The first one waits until you finish or close the welcome page,
  so you can turn it off before anything is sent; while it's off nothing is sent and versions you
  reach then are never sent later. Like any web server, Umami sees your IP address and browser
  user agent when the event arrives: it keeps an approximate location and the system type and does not
  store the address. Builds run from a source checkout, headless instances and scratch data folders
  never send it. Starting over with a new data folder counts as a new install.

- **Updates:** Sparkle checks `raw.githubusercontent.com/roarbrowser/roar/gh-pages/appcast.xml`
  (`main/appcast.xml` up to 1.43.11; the Intel build uses its own appcast; Windows reads
  `appcast-windows-x64.xml`, or `appcast-windows-x64-beta.xml` with beta updates on, on the `gh-pages`
  branch) and downloads new releases from GitHub.
  Checks send no system profile; GitHub sees your IP address and Roar's version, as with any download.
- **Search:** what you type in the command bar or new tab goes to your search engine
  (DuckDuckGo by default; changeable in Settings). Web search for the chat uses DuckDuckGo's
  HTML page from a throwaway profile.
- **AI providers:** only the ones you set up: an API with your key (for example `api.openai.com`,
  `api.anthropic.com`), a local server on `localhost`, or an AI command-line tool you have installed
  and signed in to (such as Claude Code), which sends your messages, and any page text you include,
  to that tool's own service under its own terms.
- **Name downloads with AI (off by default):** when a download finishes, its file name, the page title and
  the download's address go to your default chat model, which suggests a clearer name. Never for ghost tabs.
  Turn it on in Settings > Model chat.
- **Gmail in the sidebar (on by default):** Roar checks each space's unread Gmail
  (`mail.google.com/mail/u/<n>/feed/atom`, up to 6 accounts) with that space's own Google cookies,
  at launch and every few minutes. Turn it off in Settings > Sidebar modules.
- **Outlook in the sidebar (on by default):** when a space is signed in to Outlook, Roar loads
  `outlook.cloud.microsoft` in a hidden page with that space's cookies to list unread inbox mail.
  Turn it off in Settings > Sidebar modules.
- **GitHub pull requests folder (on by default when the gh CLI is installed):** Roar runs
  `gh api search/issues` with your `gh` login at launch and every 10 minutes.
- **Savanna (easter egg):** opening it reads your GitHub login through `gh` and loads your public
  contributions calendar from `github.com`.
- **Page text index (on by default):** to search pages you've visited, Roar keeps their text in its
  data folder on your computer (not from ghost tabs). Nothing is sent anywhere; turn it off in Settings > Privacy.
- **AI agents:** any agent you connect (through Roar's MCP server or the debugging port) can see and
  act on the pages in spaces you allow agents in, signed in as you, and what it reads goes to that
  agent's AI provider. Ghost tabs are hidden from agents. Turn a space's agent access off by clicking
  its dot in the sidebar. The agent port is on by default; turn it off in Settings > Agents if you
  don't use agents. On a Mac the port refuses clients without this launch's token. You are responsible for what agents you connect do in your accounts; Roar is
  provided as is, without warranty, under the MIT License.
- **Dictation:** the speech model is downloaded from Hugging Face the first time you use it.
- **uBlock Origin Lite:** ships with its filter rules built in; Roar fetches no lists for it.
- **Site tweaks:** scripts, styles and their stored values stay in the profile (never synced) and
  are part of Roar's backups. Agents in spaces you open to them can read and edit them, so an agent
  can write or fix a tweak for you. On a Mac, Settings > Extensions can give every space the same
  scripts and styles, on this computer only: stored values stay per space, and no agent can reach
  Site tweaks while that's on. Roar contacts only the URLs a tweak names: where you install it from,
  its `@require`/`@resource` files, its update URL (checked daily; updates wait for you to review
  the diff), and hosts a script requests, which must be in its `@connect` list or allowed by you.
- **AI sites in the sidebar:** the sites you open there (for example `chatgpt.com`, `claude.ai`,
  `gemini.google.com`, `perplexity.ai`, `grok.com`, `chat.mistral.ai`, `copilot.microsoft.com`)
  load like any web page, with that space's cookies.
- **Chrome Web Store:** `chromewebstore.google.com`, only when you open it to install or update an extension.

Roar is built on Chromium (via CEF) and does not turn off Chromium's own background networking,
so Chromium components may still make requests of their own (for example to
check for extension updates or component updates); these background services stay
enabled. Widevine (DRM video) is enabled and Chromium may download its module when a site asks for it.
Roar identifies itself to sites as Chrome-compatible: its client hints name the "Google Chrome" brand,
like its user agent, and it turns off the `navigator.webdriver` automation flag Chromium sets.
These are compatibility settings, not permission to ignore a site's terms; follow each site's rules on automated access.
It is not a "zero outbound connections" browser. This list comes from reading Roar's source,
not from a network capture.
