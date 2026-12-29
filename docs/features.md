# Roar features in detail

The [README](https://github.com/roarbrowser/roar) covers what Roar is and how to install it. This page lists the browsing features, shortcuts, uninstall steps, how Roar is built and its known limits.

## For browsing

**Tabs that stay tidy**
- A vertical sidebar with pinned tabs (⌘D), pinned groups and tab groups; drag to reorder.
- Each tab has a thin bar that shrinks while you ignore it; when it runs out the tab moves to
  Archived (after 6h, 12h, 1 day or 1 week, or never). ⇧⌘K archives now, ⇧⌘T brings one back.
- ⌃Tab switches tabs most recently used first; ⌘1–⌘9 jumps straight to one, not counting pinned tabs.
- A speaker on tabs playing audio; click it to mute.

**Spaces and privacy**
- Spaces keep separate tabs and a separate profile (logins, cookies, extensions): ⌃1–⌃9 or ⇧⌘[ ⇧⌘].
- Settings > Extensions copies an extension to another space with its data, so it arrives signed in. Roar restarts to do it. An extension's cookies on its own website, and any localStorage it keeps, stay behind.
- Ghost tabs (⇧⌘N): on Mac, a ghost session is the incognito copy of the space you open it from, as in
  Chrome: its cookies, logins and cache stay in memory and are gone when its last tab closes. On Windows it
  uses a throwaway profile per session, deleted within seconds of the last ghost tab closing (or on the next
  launch). Ghost tabs are not a guarantee against someone with access to your computer.
- Extensions you allow in incognito run in ghost tabs (Mac): Settings > Extensions > Allow in ghost tabs.
  Agents can't reach those extensions' pages and workers in that space, since they reach the ghost tabs.
- Copy Link Address unwraps Outlook Safe Links and `.mcas.ms` wrappers.
- uBlock Origin Lite is built in; other Chrome extensions install as usual.
- Site tweaks: built-in userscripts (GM_* and GM.* APIs) and userstyles (UserCSS with settings,
  less and stylus). Open any `.user.js` or `.user.css` link to install one; each site's tweaks and
  their menu commands are in the address bar's site menu. Backups keep everything (settings, stored
  values, allowed hosts, downloaded @require files, run order). Importing one, or a Violentmonkey or
  Tampermonkey zip or a Stylus export, shows a preview where each item is added, replaced or skipped.
  In ghost tabs, scripts you switch to "Run in ghost tabs" run with a copy of their stored data; the
  others are off there, and a ghost tab's site menu turns them on for that ghost session only.
  Nothing a ghost session changes comes back.

**Getting around**
- One command bar (⌘T, ⌘L) for addresses, search, open tabs, history and the text of pages
  you've visited. Type `>` for commands.
- Split view (⌘\\), or drag a tab onto another: left half for side by side, right half for top and bottom.
- Two links side by side: ⌥⌘-click one link (it gets a small 1), then ⌥⌘-click another, and both open in a split; Esc
  or the same link again clears the mark. Also in a link's right-click menu, or select text with exactly two links in it.
- Reader mode (⌥⌘R), find in page (⌘F), per-site zoom, swipe back and forward.
- Picture-in-picture for the video on any page (⇧⌘P, or right-click the tab), even in embedded players and
  on sites that turn it off; or float any tab in a mini window (⇧⌘F).
- Full screen in two steps (🌐F or ⌃⌘F): the first press hides the sidebar so the page fills the window, the
  second goes native full screen and the third comes back.
- New windows (⌘N) start with your spaces and pinned tabs.

**Small things that add up**
- Copy any page as Markdown (⇧⌘C) or save it to Downloads.
- Boards (command bar: New board): a canvas per space for tab screenshots (whole page or a region),
  links, notes and pen drawings; click a screenshot to reopen its page. Open one from the command bar
  or by right-clicking a tab or empty sidebar space.
- Close all tabs: right-click Tabs, a tab group, Split, Artifacts or Ghost. Pinned tabs stay, and the
  others can come back from Recently Closed (ghost tabs leave no trace). Ghost also has an X on its
  header that closes the whole group.
- Settings > Model chat lists what you've set up in the order Roar tries it: drag to reorder, and remove
  anything you don't use. Removing a coding assistant leaves it installed on your Mac.
- Unread Gmail in the sidebar, with Read, Move and Delete per message.
- Your open GitHub pull requests with activity in the last 60 days as a live folder (via `gh`). Change the
  search in Settings > Sidebar modules; `@today-60d` in it means 60 days ago.
- Sign-in popups open as sidebar tabs, not stray windows.
- A history page (⌘Y) with search and a day-by-day view; Reopen All Tabs from Last Session.

<details>
<summary><b>Keyboard shortcuts</b></summary>

| Shortcut | Action |
|---|---|
| ⌘T / ⌘L | Command bar: new tab / current tab |
| ⌘N / ⇧⌘N | New window / ghost tab |
| ⌘D | Pin tab |
| ⇧⌘K / ⇧⌘T | Archive tabs now / reopen archived tab |
| ⌃Tab / ⌃⇧Tab | Next / previous tab, most recent first |
| ⌘1–⌘9 | Jump to tab (pinned tabs aren't counted) |
| ⌃1–⌃9, ⇧⌘[ / ⇧⌘] | Switch space |
| ⌘\\ | Split view |
| ⌥⌘-click two links | Open both side by side |
| ⌥⌘R | Reader mode |
| ⇧⌘C | Copy page as Markdown |
| ⇧⌘P / ⇧⌘F | Picture-in-picture / float tab |
| ⌘F, ⌘G / ⇧⌘G | Find, next / previous |
| ⌘+ / ⌘− / ⌘0 | Zoom |
| ⌘Y / ⇧⌘J | History / downloads |
| ⌥⌘B / ⌥⌘I | Toggle sidebar / DevTools |
| 🌐F or ⌃⌘F | Fill the window, then full screen |

</details>

## Uninstall

**Mac:** Roar › **Uninstall Roar…**, or, if Roar won't start, open **Uninstall Roar** from the DMG. Roar quits and goes to the Trash with its caches, logs and update settings, and its MCP server and session hooks come out of your agents' configs (each edited file is backed up as `<file>.roar-uninstall.bak`). **Keep my data** (on by default) keeps your logins, tabs and spaces in `~/Library/Application Support/Roar` for a later install; turn it off to trash those and the API keys saved for model chat too. A `brew` install can also use `brew uninstall --cask roar`, which removes only the app.

**Windows:** Settings › Apps › Roar › Uninstall. It asks whether to keep your data in `%APPDATA%\Roar`, and takes Roar out of agent configs the same way.

## How it works

CEF binds a Chrome-style window to the first Chrome-style BrowserView it hosts, so
Roar uses a frameless Alloy shell window for the sidebar and one frameless Chrome-style
window per tab, attached as a macOS child window over the content area. The command bar
and toast are small Alloy child windows. Chrome style on tabs is what keeps extensions,
DevTools and CDP working. See `src/controller.h`.

The UI is HTML in `resources/ui`, served from `roar://ui/`, and talks to C++ through the
CEF message router (`window.roarQuery`). Web pages may only send `extract.result` or `index.result` with a
nonce Roar issued to that tab.

## Known limits

- Page-text search stores page text unencrypted in the data dir (mode 0600). Turn it off in Settings, or clear it with "Forget saved text" there ("Forget saved page text" in the command bar).
- H.264 and AAC need a CEF built with proprietary codecs. The stock CEF that `scripts/build.sh` fetches plays WebM, VP9 and AV1 but not many `.mp4` sources;
  `scripts/build-cef-codecs.sh` builds one that does, with Roar's Chromium patches (hours for a first build; the checkout needs well over 100 GB).
  Releases since 1.0.1 ship this build, configured to decode H.264 and AAC with macOS's built-in video and audio decoders (VideoToolbox and AudioToolbox), with no FFmpeg H.264 or AAC decoder and no OpenH264; the release codec gate verifies that against the framework's dSYM.
  HEVC (H.265): through 0.37.14, Roar's CEF kept Chromium's HEVC parser and decoded HEVC video through macOS VideoToolbox (Roar bundles no HEVC decoder). Since 1.0.1 the shipped CEF is built with `enable_hevc_parser_and_hw_decoder=false`, so it has no HEVC parser or hardware decode path and does not play HEVC video.
  H.264 therefore needs a Mac whose VideoToolbox can decode it (progressive 8-bit 4:2:0 Baseline, Main or High; not interlaced, High 10, 4:2:2 or 4:4:4), and a VideoToolbox failure is no longer retried in software. AAC Main and LTP do not play, WebCodecs `AudioDecoder` needs a `description` for AAC, and `AudioContext.decodeAudioData()` cannot decode AAC even though `canPlayType()` reports AAC support.
  The Windows builds use stock CEF without H.264 or AAC.
- The tab sound indicator follows `<audio>` and `<video>` elements on the page itself, not Web Audio or media inside cross-origin iframes.
- Markdown extraction and Reader mode cover HTML pages; PDFs and Google Docs canvases are not handled.
- The first AppleScript call triggers a macOS Automation
  prompt.
