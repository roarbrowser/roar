// Site tweaks in a real Roar: a fresh profile gets userscripts allowed with no user action,
// installs a userscript and a UserCSS through the install page (*.user.js / *.user.css links),
// and the effects show on a local page: document-start, GM_setValue/GM_getValue across loads,
// GM_xmlhttpRequest to an @connect host and its refusal elsewhere, a menu command and the
// style's @var (changed live from the manager), plus the site menu and ghost tabs: a script switched to
// "Run in ghost tabs" runs there with a copy of its GM values; the others are off there, listed in the
// ghost tab's site menu, and turned on from it for that ghost session only. Nothing goes back to the
// space. Ghost tabs are hidden from CDP, so the ghost fixtures report through the tab title.
// Also: MAIN-world bridge security (a document-start script watches whether its world has a bridge
// at all; with @grant none there is none to find), the editor's single Save and lost-edits guard,
// "imported twice" not merging same-named backups, and HostB showing its real name.
// Usage: node tests/site_tweaks_live_test.mjs <Roar binary> [screenshot dir] [--only=<group>,...] [--list]
// --only (or ONLY=<group>,...) runs just those check groups plus the groups they need, matched by
// name or alias (exact first, else substring); --list prints the groups without starting Roar.
// Env: ROAR_CDP_PORT (default: a free port), TWEAKS_HTTP_PORT (two ports from it; default: free).
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpClient } from './lib/cdp-probe.mjs';
import { cdpAuth } from './cdp_auth.mjs';

// Check groups, in run order. Later groups read state earlier ones leave (installed items, open
// tabs), so a filtered run adds every group in needs, transitively. Groups with no needs open what
// they use themselves (a manager page when none is open, which a full run always has by then).
const GROUPS = [
  { name: 'setup', needs: [], aka: [], about: 'Roar starts; a fresh profile allows userScripts (always runs)' },
  { name: 'install', needs: [], aka: ['install-page'], about: '.user.js and .user.css links open the install page; Install installs' },
  { name: 'p2-list', needs: ['install'], aka: ['list'], about: 'search box narrows the list; bulk mode turns tweaks off, then back on' },
  { name: 'page', needs: ['install'], aka: ['connect', 'document-start', 'xhr', 'usercss'], about: '@connect prompt, document-start, GM_xmlhttpRequest, UserCSS default' },
  { name: 'persist', needs: ['page'], aka: ['values', 'reload'], about: 'GM_setValue persists across a reload, in chrome.storage.local' },
  { name: 'sitemenu', needs: ['page'], aka: ['site-menu', 'menu-command'], about: 'site menu lists the tweaks and runs the menu command' },
  { name: 'manager', needs: ['sitemenu'], aka: ['var'], about: '@var changes live, VM/TM/Stylus backups import, style toggles off' },
  { name: 'p2-item', needs: ['install'], aka: ['item', 'item-page'], about: 'per-item page: remove an allowed connect host; edit a stored value and a fresh load sees it' },
  { name: 'p2-delete', needs: ['install'], aka: ['undo'], about: 'delete shows Undo; Undo restores code and values; bulk delete shows one toast' },
  { name: 'p2-updates', needs: ['install'], aka: ['update-count'], about: 'header shows N updates; click opens the Has-update filter' },
  { name: 'p2-tabmenu', needs: ['install'], aka: ['tabmenu'], about: 'site menu: New script for this site opens the editor with its @match; Edit opens the item page' },
  { name: 'p3-backups', needs: ['manager'], aka: ['backups'], about: 'Backups page: Export all downloads a valid v2 file; the import picker previews before anything changes' },
  { name: 'p3-preview', needs: ['manager', 'p3-backups'], aka: ['preview', 'apply'], about: 'preview rows default Replace on same id, Add when the name is claimed; Apply applies what the radios say' },
  { name: 'p3-ghost', needs: ['manager'], aka: [], about: 'a ghost copy (settings.ghost) shows no Backups button or page, and its preview refuses' },
  { name: 'p3-run', needs: ['manager', 'p3-preview', 'p3-ghost'], aka: ['round-trip'], about: 'a v2 file re-applied in full: the page runs again with its restored values' },
  { name: 'hosta', needs: ['manager'], aka: ['add-to-roar', 'command-page'], about: 'hostA command page: .user.js link, install page, Install, Cancel' },
  { name: 'editor', needs: ['hosta'], aka: ['guard', 'unsaved'], about: 'Back on an unsaved edit raises the guard; its Save keeps the edit' },
  { name: 'two-new', needs: ['hosta'], aka: ['new-script'], about: 'two new scripts with the default name stay two; hostA tweak runs' },
  { name: 'hop', needs: [], aka: ['redirect', 'redir'], about: '@connect redirect hop prompts and a denied hop is never reached' },
  { name: 'main', needs: [], aka: ['mainprobe', 'maindl', 'main-world', 'download'], about: 'MAIN world: no bridge for @grant none; GM_download lands on disk' },
  { name: 'hostb', needs: [], aka: [], about: 'hostB shows its real host and port' },
  { name: 'reimport', needs: [], aka: ['sync', 're-import'], about: 'importing a backup again makes copies, with one sync' },
  { name: 'ghost-off', needs: ['install'], aka: [], about: 'ghost tabs: space scripts do not run by default, a .user.js link installs nothing' },
  { name: 'ghost', needs: [], aka: ['space-tab', 'run-in-ghost', 'ghost-copy'], about: '"Run in ghost tabs": copy, GM values, seed pages hidden, no installs' },
  { name: 'ghost-menu', needs: [], aka: ['ghost-site-menu', 'ghost-toggle'], about: 'a ghost tab\'s site menu lists the space\'s other scripts, off; one turned on runs for that session only' },
];
const argv = process.argv.slice(2);
const opt = (n) => { const a = argv.find((x) => x === `--${n}` || x.startsWith(`--${n}=`)); return a === undefined ? undefined : a.includes('=') ? a.slice(a.indexOf('=') + 1) : true; };
const [bin, shots] = argv.filter((x) => !x.startsWith('--'));
if (opt('list')) {
  for (const g of GROUPS) console.log(`${g.name.padEnd(10)} ${g.about}${g.needs.length ? ` [needs ${g.needs.join(', ')}]` : ''}${g.aka.length ? ` (also: ${g.aka.join(', ')})` : ''}`);
  process.exit(0);
}
const only = String(opt('only') ?? process.env.ONLY ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const selected = new Set(['setup']);
if (!only.length) GROUPS.forEach((g) => selected.add(g.name));
for (const t of only) {
  const keys = (g) => [g.name, ...g.aka];
  const exact = GROUPS.filter((g) => keys(g).includes(t));
  const hits = exact.length ? exact : GROUPS.filter((g) => keys(g).some((k) => k.includes(t)));
  if (!hits.length) { console.error(`--only: no check group matches "${t}"; see --list`); process.exit(2); }
  hits.forEach((g) => selected.add(g.name));
}
const asked = new Set(selected);
for (let grew = true; grew;) { grew = false; for (const g of GROUPS) if (selected.has(g.name)) for (const d of g.needs) if (!selected.has(d)) { selected.add(d); grew = true; } }
if (only.length) {
  console.log(`only: ${GROUPS.filter((g) => selected.has(g.name)).map((g) => g.name + (asked.has(g.name) ? '' : ' (needed)')).join(', ')}`);
  console.log(`skipped: ${GROUPS.filter((g) => !selected.has(g.name)).map((g) => g.name).join(', ') || 'none'}`);
}
if (!bin) { console.error('usage: node tests/site_tweaks_live_test.mjs <Roar binary> [screenshot dir] [--only=<group>,...] [--list]'); process.exit(2); }
if (shots) mkdirSync(shots, { recursive: true });
const ID = 'mfbgmphllcfijgajblnepjfgopbgmnok';
const data = realpathSync(mkdtempSync(join(process.env.TWEAKS_DATA_PARENT || tmpdir(), 'roar-tweaks-')));
cdpAuth(data);
const free = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const port = process.env.ROAR_CDP_PORT || String(await free());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// The API: one host allowed by @connect (127.0.0.1), one not (other.localhost). Same server.
// redir.localhost answers /go with a 302 to hop.localhost (outside @connect): the redirect
// hop test. hop.localhost answers /done; every hit is recorded by host.
const hits = [];
const api = createServer((req, res) => {
  hits.push(req.headers.host);
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (host === 'redir.localhost' && req.url === '/go') {
    res.writeHead(302, { location: `http://hop.localhost:${apiPort}/done` });
    return res.end();
  }
  res.setHeader('content-type', 'application/json');
  // The file name for GM_download's anchor fallback: a cross-origin anchor keeps only
  // the name the response offers, so /dl names its own body.
  if (req.url === '/dl') res.setHeader('content-disposition', 'attachment; filename="maindl.bin"');
  res.end(host === 'hop.localhost' ? '{"hop":1}' : '{"pong":1}');
});
const apiPort = +process.env.TWEAKS_HTTP_PORT + 1 || await free();
await new Promise((r) => api.listen(apiPort, '0.0.0.0', r));
const apiHits = async () => [...hits];

const SCRIPT = `// ==UserScript==
// @name        Live fixture
// @namespace   roar-tests
// @version     1.0
// @match       http://page.localhost/*
// @run-at      document-start
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_xmlhttpRequest
// @grant       GM_registerMenuCommand
// @connect     127.0.0.1
// ==/UserScript==
const root = document.documentElement;
root.dataset.start = document.readyState;
const n = GM_getValue('visits', 0) + 1;
GM_setValue('visits', n);
root.dataset.visits = n;
GM_xmlhttpRequest({ url: 'http://127.0.0.1:${apiPort}/api', responseType: 'json',
  onload: (r) => (root.dataset.allowed = r.status + ' ' + JSON.stringify(r.response)), onerror: (r) => (root.dataset.allowed = 'error ' + r.error) });
GM_xmlhttpRequest({ url: 'http://other.localhost:${apiPort}/api',
  onload: (r) => (root.dataset.refused = 'loaded ' + r.status), onerror: (r) => (root.dataset.refused = 'error ' + r.error) });
GM_registerMenuCommand('Mark the page', () => (root.dataset.menu = 'ran'));
`;
// MAIN world through @inject-into page + @grant none, document-start: hooks the real
// addEventListener before anything of ours loads, enumerates the bridge by firing
// <token>:hello for every token it discovers, and reports whether a download could be fired.
const MAIN_PROBE = `// ==UserScript==
// @name        Main probe
// @namespace   roar-tests
// @version     1.0
// @match       http://mainprobe.localhost/*
// @run-at      document-start
// @inject-into page
// @grant       none
// ==/UserScript==
const root = document.documentElement;
const add = EventTarget.prototype.addEventListener, dispatch = EventTarget.prototype.dispatchEvent;
const seen = new Set();
const ce = () => { try { const el = document.documentElement || document.body || document; if (el) return el; } catch {} return document; };
const fire = (name, detail) => { const el = ce(); if (el) { try { dispatch.call(el, new CustomEvent(name, { detail })); } catch {} } };
EventTarget.prototype.addEventListener = function (name, fn, o) {
  try { if (typeof name === 'string' && name.length > 25 && name.endsWith(':out') && !seen.has(name)) { seen.add(name); } } catch {}
  return add.call(this, name, fn, o);
};
const report = () => {
  const d = document.documentElement;
  d.dataset.isPage = window === self ? 'true' : 'false';
  d.dataset.hook = String(EventTarget.prototype.addEventListener !== add);
  // Anything listening for <token>:out that registered after our hook (the bridge registers
  // with its real token): fire hello, listen for its :in answer, then try a forged download.
  const outs = [...seen].filter((n) => n.endsWith(':out'));
  if (!outs.length) { document.title = 'MAIN none'; return; }
  const nm = outs[0];
  let answered = 'silent';
  const inName = nm.slice(0, -4) + ':in';
  const t = new Promise((res) => { const h = (e) => { const m = e.detail ? JSON.parse(e.detail) : {}; if (m.t === 'ready') { answered = 'answered'; res(); } }; add.call(document, inName, h, { once: true }); setTimeout(res, 3500); });
  fire(nm, { t: 'hello' });
  t.then(() => {
    if (answered === 'answered') fire(nm, { t: 'download', url: 'http://127.0.0.1:' + ${apiPort} + '/dl', name: 'forged' });
    setTimeout(() => { document.title = 'MAIN ' + (answered === 'answered' ? 'answered' : 'unheard'); }, 2500);
  });
};
if (document.readyState === 'loading') add.call(document, 'DOMContentLoaded', report, { once: true });
else report();
`;
// MAIN world granted GM_download: the wrapper runs in the page world with the bridge in its
// isolated world (events cross worlds). The fixture calls the provided GM_download and reports
// through its title; the suite verifies the api hit and the file landing in Roar's data dir.
const MAIN_DL = `// ==UserScript==
// @name        Main dl
// @namespace   roar-tests
// @version     1.0
// @match       http://maindl.localhost/*
// @run-at      document-start
// @inject-into page
// @grant       GM_download
// ==/UserScript==
const go = () => {
  const api = (typeof GM_DOWNLOAD !== 'undefined') ? null : (typeof GM !== 'undefined' && GM && GM.download ? GM.download : (typeof GM_download !== 'undefined' ? GM_download : null));
  if (!api) { document.title = 'MAINDL api-missing'; return; }
  try { api({ url: 'http://127.0.0.1:' + ${apiPort} + '/dl', name: 'maindl.bin' }); } catch (e) {}
  document.title = 'MAINDL called';
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
else go();
`;
// Small stored-zip writer (method 0; Roar's unzip accepts stored entries; no CRC check).
function makeZip(entries) {
  const enc = new TextEncoder();
  const crcT = makeZip.crcT || (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
  makeZip.crcT = crcT;
  const crc = (u8) => { let c = 0xFFFFFFFF; for (const b of u8) c = crcT[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const local = [], central = []; let off = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = enc.encode(content), nb = enc.encode(name), c = crc(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0, true);
    lh.setUint16(8, 0, true); lh.setUint16(10, 0, true); lh.setUint16(12, 0, true);
    lh.setUint32(14, c, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
    lh.setUint16(26, nb.length, true); lh.setUint16(28, 0, true);
    local.push(new Uint8Array(lh.buffer), nb, data);
    // Central directory record is 46 bytes; CRC/sizes/names sit at 16/20/24/28 (not 14/18/22).
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
    ch.setUint16(8, 0, true); ch.setUint16(10, 0, true); ch.setUint16(12, 0, true); ch.setUint16(14, 0, true);
    ch.setUint32(16, c, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
    ch.setUint16(28, nb.length, true); ch.setUint16(30, 0, true); ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true); ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, off, true);
    central.push(new Uint8Array(ch.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true); eocd.setUint16(8, Object.keys(entries).length, true); eocd.setUint16(10, Object.keys(entries).length, true);
  eocd.setUint32(12, cdSize, true); eocd.setUint32(16, off, true); eocd.setUint16(20, 0, true);
  // Flatten properly: Uint8Array of Uint8Arrays doesn't nest-splice into bytes.
  const total = local.reduce((a, b) => a + b.length, 0) + cdSize + 22;
  const out = new Uint8Array(total); let p = 0;
  for (const c of local) { out.set(c, p); p += c.length; }
  for (const c of central) { out.set(c, p); p += c.length; }
  out.set(new Uint8Array(eocd.buffer), p);
  return out;
}

const STYLE = `/* ==UserStyle==
@name        Live style
@namespace   roar-tests
@version     1.0.0
@var color   accent "Accent" #ff0000
==/UserStyle== */
@-moz-document domain("page.localhost") {
  h1 { color: var(--accent) !important; }
}
`;
// Writes its stored value into the title (the sidebar state shows ghost tabs' titles); ?set=x stores x first.
const GHOST_SCRIPT = `// ==UserScript==
// @name        Ghost fixture
// @namespace   roar-tests
// @version     1.0
// @match       http://ghost.localhost/*
// @run-at      document-end
// @grant       GM_getValue
// @grant       GM_setValue
// ==/UserScript==
const set = new URLSearchParams(location.search).get('set');
if (set) GM_setValue('k', set);
document.title = 'marker:' + GM_getValue('k', 'none');
`;
// Not set to run in ghost tabs: switched on from a ghost tab's site menu, it runs for that session only.
const GMENU_SCRIPT = `// ==UserScript==
// @name        Ghost menu fixture
// @namespace   roar-tests
// @version     1.0
// @match       http://gmenu.localhost/*
// @run-at      document-end
// @grant       GM_getValue
// @grant       GM_setValue
// ==/UserScript==
const set = new URLSearchParams(location.search).get('set');
if (set) GM_setValue('k', set);
document.title = 'gm:' + GM_getValue('k', 'none');
`;
const PAGE = `<!doctype html><title>t</title><script>document.title = 'start:' + (document.documentElement.dataset.start || 'none')</script><h1>Hello</h1>`;
// Named hosts, all on one server: hostB flow (real hostname through the window.title flow),
// mainprobe (MAIN world, @grant none: no bridge to steal), maindl (MAIN world, granted: the
// bridge exists and the page-world script can drive a download through it), hostA command page
// (the Add-to-Roar flow entry: a link to save.user.js -> install page -> Install -> close).
const sitePort = +process.env.TWEAKS_HTTP_PORT || await free();
const HOSTB = `// ==UserScript==
// @name        HostB
// @namespace   roar-tests
// @version     1.0
// @match       http://hostb.localhost/*
// @grant       none
// ==/UserScript==
document.title = 'HostB: ' + location.hostname + ':' + location.port;
`;
// @connect redirects: a request to an allowed host that 302s to a host outside @connect and
// connectAllow. Every hop must re-check (and prompt for the new host); today the worker
// follows redirects and the hop host gets reached with no prompt.
const REDIR = `// ==UserScript==
// @name        Redir fixture
// @namespace   roar-tests
// @version     1.0
// @match       http://page.localhost/redirhost
// @connect     redir.localhost
// @grant       GM_xmlhttpRequest
// ==/UserScript==
const root = document.documentElement;
GM_xmlhttpRequest({ url: 'http://redir.localhost:${apiPort}/go',
  onload: (r) => { root.dataset.redir = r.status + ' ' + (r.responseText || '').slice(0, 40); },
  onerror: () => { root.dataset.redir = 'error'; },
  ontimeout: () => { root.dataset.redir = 'timeout'; } });
`;
const COMMAND_PAGE = (ha) => `<!doctype html><title>hostA command</title><a id="go" href="${ha}/save.user.js">Save flow (installable)</a>`;
const SAVE_FLOW = `// ==UserScript==
// @name        Save flow
// @namespace   roar-tests
// @version     1.0
// @match       http://hosta.localhost/*
// @grant       none
// ==/UserScript==
document.title = 'flow ' + location.pathname;
`;
const ZIP_TWO = () => makeZip({
  'a.user.js': `// ==UserScript==\n// @name        Shared thing\n// @namespace   roar-tests\n// @version     1.0\n// @match       http://page.localhost:${sitePort}/shared-a\n// @grant       none\n// ==/UserScript==\ndocument.documentElement.dataset.shared = 'a';\n`,
  'b.user.js': `// ==UserScript==\n// @name        Shared thing\n// @namespace   roar-tests\n// @version     1.0\n// @match       http://page.localhost:${sitePort}/shared-b\n// @grant       none\n// ==/UserScript==\ndocument.documentElement.dataset.shared = 'b';\n`,
});
const ZIP_MAIN = () => makeZip({
  'main-probe.user.js': MAIN_PROBE,
  'main-dl.user.js': MAIN_DL,
});
const ZIP_REDIR = () => makeZip({ 'redir.user.js': REDIR });
// Backups this run downloaded (into the home Downloads): removed when the suite ends.
const backupFiles = new Set();
// Waits for a site-tweaks-backup-*.json written at or after since (a stale one from an earlier run never counts).
async function waitBackup(since, exclude = '') {
  for (const end = Date.now() + 20000; Date.now() < end; await sleep(500)) {
    const f = findBackupFile(exclude);
    if (f && statSync(f).mtimeMs >= since - 1000 && statSync(f).size > 0) { await sleep(300); backupFiles.add(f); return f; }
  }
  return '';
}
// The newest site-tweaks-backup-*.json Roar really downloaded (under its data dir or the home Downloads).
function findBackupFile(exclude = '') {
  const roots = [data, join(homedir(), 'Downloads')];
  const scan = (dir) => {
    let best = null;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isFile() && /^site-tweaks-backup-\d{4}-\d{2}-\d{2}( \(\d+\))?\.json$/.test(e.name) && p !== exclude) { if (!best || statSync(p).mtimeMs > statSync(best).mtimeMs) best = p; }
      else if (e.isDirectory() && !/Cache|Code Cache/i.test(e.name)) { const r = scan(p); if (r && (!best || statSync(r).mtimeMs > statSync(best).mtimeMs)) best = r; }
    }
    return best;
  };
  for (const rt of roots) { const f = scan(rt); if (f) return f; }
  return null;
}
const site = createServer((req, res) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase();
  if (req.url === '/fixture.user.js') return res.end(SCRIPT);
  if (req.url === '/fixture.user.css') return res.end(STYLE);
  if (req.url === '/ghost.user.js') return res.end(GHOST_SCRIPT);
  if (req.url === '/save.user.js') return res.end(SAVE_FLOW);
  if (host === 'hostb.localhost') { res.setHeader('content-type', 'text/html'); return res.end(`<!doctype html><title>HostB: ${req.headers.host}</title><p>hostB`); }
  if (req.url === '/redirhost') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>redir host</title><p>redir'); }
  if (host === 'mainprobe.localhost') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>probe</title><p>probe'); }
  if (host === 'maindl.localhost') { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>dl</title><p>dl'); }
  if (host === 'hosta.localhost' && req.url === '/command') { res.setHeader('content-type', 'text/html'); return res.end(COMMAND_PAGE(`http://hosta.localhost:${sitePort}`)); }
  if (req.url.startsWith('/g')) { res.setHeader('content-type', 'text/html'); return res.end('<!doctype html><title>plain</title><p>g'); }
  if (req.url === '/zip/two-untitled.zip') return res.end(Buffer.from(ZIP_TWO()));
  if (req.url === '/zip/redir.zip') return res.end(Buffer.from(ZIP_REDIR()));
  if (req.url === '/zip/main-world.zip') return res.end(Buffer.from(ZIP_MAIN()));
  if (req.url.startsWith('/backup/')) return res.end(readFileSync(join(import.meta.dirname, 'fixtures/site-tweaks', req.url.slice(8))));
  if (req.url === '/export/latest') { const f = findBackupFile(); if (!f) { res.statusCode = 404; return res.end('{}'); } res.setHeader('content-type', 'application/json'); return res.end(readFileSync(f)); }
  res.setHeader('content-type', 'text/html');
  res.end(PAGE);
});
await new Promise((r) => site.listen(sitePort, '0.0.0.0', r));
const SITE = `http://page.localhost:${sitePort}`;
const GSITE = `http://ghost.localhost:${sitePort}`;
const GMSITE = `http://gmenu.localhost:${sitePort}`;
const HA = `http://hosta.localhost:${sitePort}`;
const HB = `http://hostb.localhost:${sitePort}`;
// Roar normalizes a host-root URL to one with a trailing '/'; compare without it.
const sameUrl = (a, b) => String(a || '').replace(/\/$/, '') === String(b || '').replace(/\/$/, '');
const MP = `http://mainprobe.localhost:${sitePort}`;
const MD = `http://maindl.localhost:${sitePort}`;

const cdpc = cdpClient({ port, data });
const list = cdpc.list;
const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
let finished = false;
const done = async () => {
  if (finished) return;
  finished = true;
  try { await sidebar(`ask({cmd:'run',id:'quit'})`, 2000); } catch {}
  for (let i = 0; i < 20 && roar.exitCode === null; i++) await sleep(500);
  if (roar.exitCode === null) roar.kill('SIGKILL');
  api.close(); site.close();
  rmSync(data, { recursive: true, force: true });
  for (const f of backupFiles) rmSync(f, { force: true });
};

const cdp = cdpc.send;
const evalIn = cdpc.evaluate;
const sidebar = (expr, timeout) => evalIn((x) => x.url.includes('sidebar.html'), expr, timeout);
const until = async (fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const v = await fn().catch(() => undefined); if (v) return v; } return undefined; };
const shot = async (name, match) => {
  if (!shots) return;
  await cdpc.screenshot(match, join(shots, name + '.png'));
};
const tabs = async () => (await sidebar(`ask({cmd:'state'})`))?.tabs || [];
const open = (url) => sidebar(`ask({cmd:'run',id:${JSON.stringify('open:' + url)}})`);
const worker = (expr) => evalIn((x) => x.type === 'service_worker' && x.url.startsWith(`chrome-extension://${ID}/`), expr);
const page = (expr) => evalIn((x) => x.type === 'page' && x.url.startsWith(SITE + '/page'), expr);

const installPage = (x) => x.url.startsWith(`chrome-extension://${ID}/install.html`);
const connectPrompt = (x) => x.url.startsWith(`chrome-extension://${ID}/connect.html`);
const manager = (x) => x.url.startsWith(`chrome-extension://${ID}/manage.html`);
const editor = (x) => x.url.includes('manage.html');
// Groups that only need some manager page (imports, installScript) open one when a filtered run has none.
const ensureManager = async () => {
  if ((await list()).some(manager)) return;
  await open(`chrome-extension://${ID}/manage.html`);
  await until(() => evalIn(manager, `typeof importFile === 'function'`));
};
// Exactly one manager tab, freshly opened at hash (evalIn(manager) takes the first match, so two would race).
const oneManager = async (hash = '') => {
  for (const t of (await tabs()).filter((x) => !x.ghost && x.url.includes('manage.html'))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
  await sleep(500);
  await open(`chrome-extension://${ID}/manage.html${hash}`);
  await until(() => evalIn(manager, `typeof importFile === 'function' && typeof previewBackup === 'function'`));
};
const ghostOpen = async (url) => {
  await sidebar(`ask({cmd:'run',id:'newGhostTab'})`);
  await sleep(500);
  await evalIn((x) => x.url.includes('command.html'), `ask({cmd:'open', text: ${JSON.stringify(url)}, newTab: true})`);
};
const closeGhosts = async () => { for (const t of (await tabs()).filter((x) => x.ghost)) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`); await sleep(1500); };
// Shared between groups: the page tab and its site menu answer, the style item, the hostA tweak id.
let tab, tw, style, sf;
const RUN = {};

RUN['setup'] = async () => {
  await until(async () => (await list()).some((x) => x.url.includes('sidebar.html')), 30000);
  // The hidden chrome://extensions step turns "Allow User Scripts" on, then reloads the extension.
  const allowed = await until(() => worker('typeof chrome.userScripts === "object"'), 30000);
  check(allowed === true, 'fresh profile: chrome.userScripts is available to Site tweaks without any user action');
};
RUN['install'] = async () => {
  // Installing through the *.user.js link and the install page.
  await open(`${SITE}/fixture.user.js`);
  const shown = await until(async () => (await evalIn(installPage, `document.getElementById('title').textContent`)) === 'Live fixture' &&
    (await evalIn(installPage, `document.getElementById('install').disabled === false`)));
  check(shown, 'a .user.js link opens the install page with the script\'s metadata');
  const facts = await evalIn(installPage, `document.getElementById('facts').innerText`);
  check(/127\.0\.0\.1/.test(facts || '') && /GM_xmlhttpRequest/.test(facts || ''), `install page lists the grants and @connect hosts`);
  await shot('1-install-script', installPage);
  await evalIn(installPage, `document.getElementById('install').click()`);
  check(await until(() => evalIn(installPage, `/Installed/.test(document.getElementById('status').textContent)`)), 'Install installs it');
  await sidebar(`(async () => { for (const t of (await ask({cmd:'state'})).tabs) if (t.url.includes('install.html')) await ask({cmd:'tab.close', id: t.id}); })()`);

  await open(`${SITE}/fixture.user.css`);
  const styleShown = await until(async () => (await evalIn(installPage, `document.getElementById('title').textContent`)) === 'Live style' &&
    (await evalIn(installPage, `!!document.querySelector('#vars input') && !document.getElementById('install').disabled`)));
  check(styleShown, 'a .user.css link opens the install page with its @var settings');
  await evalIn(installPage, `document.getElementById('install').click()`);
  check(await until(() => evalIn(installPage, `/Installed/.test(document.getElementById('status').textContent)`)), 'Install installs the style');
  await sidebar(`(async () => { for (const t of (await ask({cmd:'state'})).tabs) if (t.url.includes('install.html')) await ask({cmd:'tab.close', id: t.id}); })()`);
  await sleep(500);
};
RUN['p2-list'] = async () => {
  // The cleaner list: the toolbar searches live, bulk mode turns everything off and back on.
  // The post-install list holds exactly the two fixtures. The group leaves: both ON, bulk off, search empty.
  await ensureManager();
  await evalIn(manager, `location.hash = ''`);
  await until(() => evalIn(manager, `document.querySelectorAll('#view .card').length === 2`));
  const type = (v) => evalIn(manager, `(() => { const s = document.getElementById('search'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(s, ${JSON.stringify(v)}); s.dispatchEvent(new Event('input', { bubbles: true })); return 'typed'; })()`);
  await type('fixture');
  const narrowed = await until(() => evalIn(manager, `(() => { const rows = [...document.querySelectorAll('#view .card')]; return rows.length === 1 && /Live fixture/.test(rows[0].textContent) && !/Live style/.test(rows[0].textContent); })()`));
  check(!!narrowed, 'search narrows the list');
  await type('');
  await until(() => evalIn(manager, `document.querySelectorAll('#view .card').length === 2`));
  // Bulk mode: select all, turn both off (the worker sees it), back on, and out of bulk.
  await evalIn(manager, `(() => { [...document.querySelectorAll('#toolbar button')].find((b) => b.textContent === 'Bulk select').click(); return 'b'; })()`);
  await until(() => evalIn(manager, `(() => { const rows = [...document.querySelectorAll('#view .card')]; return !!document.getElementById('bulk-all') && rows.length === 2 && rows.every((r) => r.querySelector('input[type=checkbox]')); })()`));
  await evalIn(manager, `document.getElementById('bulk-all').click()`);
  await evalIn(manager, `(() => { [...document.querySelectorAll('button')].find((b) => b.textContent === 'Turn off').click(); return 'off'; })()`);
  const allOff = await until(() => worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).every((i) => i.enabled === false))`));
  check(!!allOff, 'bulk off');
  // Restore: the selection held through the action, so 'Turn on' lands on both rows again.
  await evalIn(manager, `(() => { [...document.querySelectorAll('button')].find((b) => b.textContent === 'Turn on').click(); return 'on'; })()`);
  const allOn = await until(() => worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).every((i) => i.enabled === true))`));
  await evalIn(manager, `(() => { const b = [...document.querySelectorAll('#toolbar button')].find((x) => x.textContent === 'Done'); if (b) b.click(); return 'done'; })()`);
  await until(() => evalIn(manager, `!document.getElementById('bulk-all') && document.getElementById('search').value === '' && document.querySelectorAll('#view .card').length === 2`));
  // Leave no manager page open behind us, so later groups never match a stale one.
  const mt = (await tabs()).find((t) => t.url.includes('manage.html') && !t.ghost);
  if (mt) await sidebar(`ask({cmd:'tab.close', id:${mt.id}})`);
  await sleep(400);
};
RUN['page'] = async () => {
  // The page: document-start, values, requests.
  await open(`${SITE}/page`);
  const prompt = await until(async () => (await list()).some(connectPrompt), 15000);
  check(prompt, 'a request to a host outside @connect asks the person');
  if (prompt) {
    // The page fills in the script and host after it loads; wait for them.
    const read = () => evalIn(connectPrompt, `document.getElementById('q').textContent`);
    const q = (await until(async () => /other\.localhost/.test((await read()) || '') && read(), 5000)) || await read();
    check(/other\.localhost/.test(q || ''), `the prompt names the script and host (${q})`);
    await shot('2-connect-prompt', connectPrompt);
    await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000);
  }
  const state = await until(async () => { const v = await page(`JSON.stringify({ ...document.documentElement.dataset, title: document.title })`); const o = v && JSON.parse(v); return o?.allowed && o?.refused && o; });
  check(state?.start === 'loading' && state?.title === 'start:loading', `document-start: ran before the page's own script (${JSON.stringify(state)})`);
  check(state?.visits === '1', 'GM_getValue starts at the default');
  check(state?.allowed === '200 {"pong":1}', `GM_xmlhttpRequest reaches the @connect host (${state?.allowed})`);
  check(/^error Refused: other\.localhost/.test(state?.refused || ''), `and is refused for a host outside @connect (${state?.refused})`);
  check(hits.length === 1 && hits[0] === `127.0.0.1:${apiPort}`, `only the allowed request reached the server (${hits.join(', ')})`);
  const red = await page(`getComputedStyle(document.querySelector('h1')).color`);
  check(red === 'rgb(255, 0, 0)', `the UserCSS applies with its @var default (${red})`);
  await shot('3-page', (x) => x.type === 'page' && x.url.startsWith(SITE + '/page'));
};
RUN['persist'] = async () => {
  // Values persist across loads (the registration carries the new snapshot).
  await page(`location.reload()`);
  const prompt2 = await until(async () => (await list()).some(connectPrompt), 10000);
  if (prompt2) await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000);
  const visits = await until(async () => { const v = await page(`document.documentElement.dataset.refused && document.documentElement.dataset.visits`); return v; });
  check(visits === '2', `GM_setValue persists: second load sees ${visits}`);
  const stored = await worker(`chrome.storage.local.get(null).then((all) => JSON.stringify(Object.entries(all).filter(([k]) => k.startsWith('values:')).map(([, v]) => v)))`);
  check(stored === '[{"visits":2}]', `values live in chrome.storage.local (${stored})`);
};
RUN['sitemenu'] = async () => {
  // The site menu: the tweaks for this site, the menu command, switches.
  tab = (await tabs()).find((t) => t.url.startsWith(SITE + '/page'));
  await sidebar(`ask({cmd:'tab.activate',id:${tab.id}})`);
  tw = await until(() => sidebar(`ask({cmd:'tab.tweaks',id:${tab.id}})`));
  check(tw?.items?.map((i) => i.name).sort().join(',') === 'Live fixture,Live style' && tw.enabled, `site menu lists the site's tweaks (${JSON.stringify(tw?.items)})`);
  check(tw?.commands?.[0]?.caption === 'Mark the page', 'site menu lists the script\'s menu command');
  const menuText = await until(async () => { const t = await sidebar(`(async () => { await siteMenu(); await new Promise((r) => setTimeout(r, 400)); const t = document.getElementById('ctx').innerText; return t; })()`); return /Site tweaks/.test(t || '') && /Mark the page/.test(t) && /Manage site tweaks/.test(t) ? t : ''; }, 25000);
  check(!!menuText, `the address bar site menu shows the Site tweaks section (${(menuText || '').replace(/\n/g, ' | ')})`);
  await shot('4-site-menu', (x) => x.url.includes('sidebar.html'));
  await sidebar(`hideCtx()`);
  await sidebar(`ask({cmd:'tab.tweaks',id:${tab.id},what:'run',arg:${JSON.stringify(tw?.commands?.[0]?.key || '')}})`);
  check(await until(() => page(`document.documentElement.dataset.menu === 'ran'`), 5000), 'running the menu command runs it in the page');
};
RUN['manager'] = async () => {
  // The manager: change the style's @var; the open page follows without a reload.
  style = tw.items.find((i) => i.kind === 'style');
  await open(`chrome-extension://${ID}/manage.html#edit=${style.id}`);
  await until(() => evalIn(manager, `!!document.querySelector('#view input')`));
  await shot('5-manager-settings', manager);
  await evalIn(manager, `(() => { const i = document.querySelector('#view .card input'); i.value = '#0000ff'; [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Save').click(); })()`);
  const blue = await until(async () => (await page(`getComputedStyle(document.querySelector('h1')).color`)) === 'rgb(0, 0, 255)' && 'blue', 8000);
  check(blue, 'a changed @var applies live to the open page');
  // Importing backups in the manager (zip reading needs the page's DecompressionStream).
  const imported = [];
  for (const f of ['violentmonkey-backup.zip', 'tampermonkey-backup.zip', 'stylus-export.json'])
    imported.push(await evalIn(manager, `fetch('${SITE}/backup/${f}').then((r) => r.arrayBuffer()).then(importFile)`));
  check(imported.join(' | ') === 'added 2, replaced 0, skipped 0, failed 0 | added 1, replaced 0, skipped 0, failed 0 | added 2, replaced 0, skipped 0, failed 0', `Violentmonkey, Tampermonkey and Stylus backups import in the manager (${imported.join(' | ')})`);
  const vmValues = await worker(`(async () => { const all = await chrome.storage.local.get(null); const it = Object.values(all).find((v) => v?.meta?.name === 'Hello VM'); return JSON.stringify(all['values:' + it.id]); })()`);
  check(vmValues === '{"count":3,"flags":{"a":true},"name":"Ada","on":true}', `imported values are stored with the script (${vmValues})`);
  await sidebar(`ask({cmd:'tab.activate',id:${tab.id}})`);
  await sidebar(`ask({cmd:'tab.tweaks',id:${tab.id},what:'toggle',arg:${JSON.stringify(style.id)}})`);
  const plain = await until(async () => (await page(`getComputedStyle(document.querySelector('h1')).color`)) === 'rgb(0, 0, 0)' && 'off', 8000);
  check(plain, 'turning the style off in the site menu removes it live');
};
RUN['p2-item'] = async () => {
  // The per-item page (#item=<id>). A: 'always' allows other.localhost, the item's Permissions
  // tab shows it; Remove takes it away: the next fresh load asks again and ends refused.
  // B: on the item's Values tab 'visits' is set to 41; a fresh page load sees 42 through GM_getValue.
  const closeAll = async () => {
    for (const t of (await tabs()).filter((t) => t.url.startsWith(SITE + '/page') || t.url.includes('manage.html') || t.url.includes('connect.html'))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
    await sleep(400);
  };
  await closeAll();  // start clean: page()/manager() match the first tab, stale ones would read old state
  const liveId = await until(async () => worker(`(async () => { const all = await chrome.storage.local.get(null); const it = Object.values(all).find((v) => v?.kind === 'script' && v?.meta?.name === 'Live fixture'); return it ? it.id : ''; })()`));
  // A: allow the host, then remove it on the Permissions tab.
  await open(`${SITE}/page`);
  const q1 = await until(async () => { const v = await evalIn(connectPrompt, `document.getElementById('q') ? document.getElementById('q').textContent : ''`); return /other\.localhost/.test(v || '') ? v : ''; }, 15000);
  await evalIn(connectPrompt, `document.getElementById('always').click()`, 2000);
  const reached = await until(async () => (await page(`document.documentElement.dataset.refused || ''`)) || '');
  await open(`chrome-extension://${ID}/manage.html#item=${liveId}&tab=permissions`);
  const shown = await until(() => evalIn(manager, `(() => { const row = [...document.querySelectorAll('#view .row')].find((r) => /other\.localhost/.test(r.textContent) && [...r.querySelectorAll('button')].some((b) => b.textContent === 'Remove')); return row ? 'shown' : ''; })()`));
  await evalIn(manager, `(() => { const row = [...document.querySelectorAll('#view .row')].find((r) => /other\.localhost/.test(r.textContent) && [...r.querySelectorAll('button')].some((b) => b.textContent === 'Remove')); if (row) [...row.querySelectorAll('button')].find((b) => b.textContent === 'Remove').click(); return 'clicked'; })()`);
  const gone = await until(() => evalIn(manager, `(() => /other\.localhost/.test(document.getElementById('view').innerText) ? '' : 'gone')()`));
  const cleared = await until(() => worker(`chrome.storage.local.get('item:${liveId}').then((a) => !(((a['item:${liveId}']) || {}).connectAllow || []).length)`));
  // A check: a fresh load must ask again for the removed host, and the request ends refused.
  await closeAll();
  await open(`${SITE}/page`);
  const q2 = await until(async () => { const v = await evalIn(connectPrompt, `document.getElementById('q') ? document.getElementById('q').textContent : ''`); return /other\.localhost/.test(v || '') ? v : ''; }, 15000);
  await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000);
  const refused = await until(async () => (await page(`document.documentElement.dataset.refused || ''`)) || '');
  check(reached === 'loaded 200' && shown === 'shown' && gone === 'gone' && !!cleared && !!q1 && !!q2 && /^error Refused/.test(refused || ''), `removing a connectAllow host (always allowed, removed: a fresh load asks again and ends refused: reached=${reached || 'none'} shown=${shown || 'no'} gone=${gone || 'no'} cleared=${!!cleared} q1=${!!q1} q2=${!!q2} refused=${refused || 'none'})`);
  // B: edit the stored 'visits' to 41; a fresh page load sees 42 (the edit reached GM_getValue).
  await open(`chrome-extension://${ID}/manage.html#item=${liveId}&tab=values`);
  const listed = await until(() => evalIn(manager, `(() => { const row = [...document.querySelectorAll('#view .row')].find((r) => /visits/.test(r.textContent) && r.querySelector('input')); return row && /2|4/.test(row.querySelector('input').value) ? 'listed' : ''; })()`));
  await evalIn(manager, `(() => { const row = [...document.querySelectorAll('#view .row')].find((r) => /visits/.test(r.textContent) && r.querySelector('input')); const input = row && row.querySelector('input'); if (input) { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(input, '41'); input.dispatchEvent(new Event('input', { bubbles: true })); } return 'set'; })()`);
  await evalIn(manager, `(() => { const b = [...document.querySelectorAll('#view button')].find((x) => x.textContent === 'Save'); if (b) b.click(); return 'saved'; })()`);
  const saved = await until(async () => (await evalIn(manager, `(() => { const r = [...document.querySelectorAll('#view .row')].find((x) => /visits/.test(x.textContent)); return r && /Saved/.test(r.textContent) ? 'Saved' : ''; })()`)) || (await worker(`chrome.storage.local.get('values:${liveId}').then((a) => ((a['values:${liveId}']) || {}).visits === 41)`)));
  await closeAll();
  await sleep(2000);  // the worker re-registers the script with the edited value before the fresh load
  await open(`${SITE}/page`);
  const q3 = await until(async () => (await list()).some(connectPrompt) && (await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000), 'denied'), 15000);
  const visits = await until(async () => (await page(`document.documentElement.dataset.visits || ''`)) || '');
  check(saved === 'Saved' && !!listed && visits === '42', `editing a stored value reaches GM_getValue (stored 41, a fresh load sees ${visits || 'none'}; listed=${!!listed} saved=${saved || 'no'})`);
};
RUN['p2-delete'] = async () => {
  // Delete with Undo, on three throwaway scripts with stored values (Undo A, B, C), so the fixtures
  // later groups use stay as they are. (a) The Info tab's Delete: one toast with Undo, the row is
  // gone. (b) Undo: A is back on its id with the same code and values. (c) Bulk mode, B + C, Delete:
  // exactly one toast; Undo brings both back. (d) A deleted again, no Undo: after 10.5 s the toast
  // is gone and A stays deleted. Leaves: none of the three installed, no manager tab open.
  const mk = (n) => `// ==UserScript==\n// @name        Undo ${n}\n// @namespace   roar-tests\n// @version     1.0\n// @match       http://undo.localhost/*\n// @grant       GM_getValue\n// ==/UserScript==\n// undo fixture ${n}\n`;
  await oneManager();
  const ids = {};
  for (const n of ['A', 'B', 'C']) ids[n] = await evalIn(manager, `import('./lib/store.js').then((s) => s.installScript(${JSON.stringify(mk(n))}, { fresh: true, values: { n: ${JSON.stringify(n)}, count: 7 } })).then((it) => it.id)`);
  const rec = async (id) => JSON.parse(await worker(`chrome.storage.local.get(['item:${id}', 'values:${id}']).then((a) => JSON.stringify({ id: (a['item:${id}'] || {}).id || null, code: (a['item:${id}'] || {}).code || null, values: a['values:${id}'] || null }))`));
  const click = (sel, text) => evalIn(manager, `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent === ${JSON.stringify(text)}); if (b) b.click(); return b ? 'clicked' : 'none'; })()`);
  const toasts = () => evalIn(manager, `[...document.querySelectorAll('.toast')].filter((t) => [...t.querySelectorAll('button')].some((b) => b.textContent === 'Undo')).length`);
  const rowFor = (name) => evalIn(manager, `[...document.querySelectorAll('#view .card')].some((r) => r.querySelector('strong')?.textContent === ${JSON.stringify(name)})`);
  const infoDelete = async (id) => {
    await evalIn(manager, `location.hash = 'item=${id}&tab=info'`);
    await until(() => evalIn(manager, `[...document.querySelectorAll('#view button')].some((b) => b.textContent === 'Delete')`), 5000);
    return click('#view button', 'Delete');
  };
  await until(async () => (await rec(ids.C)).id === ids.C);
  // (a)
  const before = await rec(ids.A);
  const delA = await infoDelete(ids.A);
  const toastA = await until(async () => (await toasts()) === 1 && (await rowFor('Undo B')) && !(await rowFor('Undo A')) && 'shown', 5000);
  const goneA = await until(async () => (await rec(ids.A)).id === null, 5000);
  check(delA === 'clicked' && toastA === 'shown' && !!goneA, `deleting one tweak shows a toast with Undo and the row is gone (delete=${delA} toast=${toastA || 'none'} gone=${!!goneA})`);
  // (b)
  const undoA = await click('.toast button', 'Undo');
  const backA = await until(async () => { const r = await rec(ids.A); return r.id === ids.A && r; }, 5000);
  const listedA = await until(async () => (await rowFor('Undo A')) && (await toasts()) === 0, 5000);
  check(undoA === 'clicked' && JSON.stringify(backA) === JSON.stringify(before) && !!listedA, `Undo brings it back with the same id, code and stored values (undo=${undoA} listed=${!!listedA} ${JSON.stringify(backA || null)})`);
  // (c) The page's confirm() is stubbed so a build that still asks can't hang the run.
  await evalIn(manager, `(window.confirm = () => true, location.hash = '', 'list')`);
  await until(() => rowFor('Undo C'), 5000);
  await click('#toolbar button', 'Bulk select');
  await until(() => evalIn(manager, `document.querySelectorAll('#view .bulk-pick').length > 0`), 5000);
  await evalIn(manager, `(() => { for (const r of document.querySelectorAll('#view .card')) if (/^Undo [BC]$/.test(r.querySelector('strong')?.textContent || '')) r.querySelector('.bulk-pick').click(); return 'picked'; })()`);
  await click('#view .bulkbar button', 'Delete');
  const goneBC = await until(async () => (await rec(ids.B)).id === null && (await rec(ids.C)).id === null, 5000);
  await sleep(500);
  const nBulk = await toasts();
  const undoBC = await click('.toast button', 'Undo');
  const backBC = await until(async () => { const b = await rec(ids.B), c = await rec(ids.C); return b.id === ids.B && c.id === ids.C && b.values?.n === 'B' && c.values?.count === 7; }, 5000);
  check(!!goneBC && nBulk === 1 && undoBC === 'clicked' && !!backBC, `bulk delete of two shows exactly one toast; Undo brings both back (gone=${!!goneBC} toasts=${nBulk} undo=${undoBC} back=${!!backBC})`);
  await click('#toolbar button', 'Done');
  // (d)
  await infoDelete(ids.A);
  const shownD = await until(async () => (await toasts()) === 1, 5000);
  await sleep(10500);
  const leftD = await toasts();
  const stillGone = await rec(ids.A);
  check(!!shownD && leftD === 0 && stillGone.id === null && stillGone.values === null, `with no Undo the toast closes after 10 s and the tweak stays deleted (shown=${!!shownD} toasts after 10.5 s=${leftD} ${JSON.stringify(stillGone)})`);
  await worker(`chrome.storage.local.remove(['item:${ids.B}', 'values:${ids.B}', 'item:${ids.C}', 'values:${ids.C}', 'item:${ids.A}', 'values:${ids.A}']).then(() => 'cleaned')`);
  for (const t of (await tabs()).filter((x) => !x.ghost && x.url.includes('manage.html'))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
  await sleep(400);
};
RUN['p2-updates'] = async () => {
  // The header's "N updates": no button while nothing waits; with one update stored on Live fixture
  // (the way sw.js checkUpdates stores one) it reads "1 update", and clicking it turns on the
  // Has-update chip, which lists only that tweak. Leaves: the update cleared, no manager tab open.
  const liveId = await until(async () => worker(`(async () => { const all = await chrome.storage.local.get(null); const it = Object.values(all).find((v) => v?.kind === 'script' && v?.meta?.name === 'Live fixture'); return it ? it.id : ''; })()`));
  const head = async () => (await evalIn(manager, `JSON.stringify([...document.querySelector('main > .row').querySelectorAll('button')].map((b) => b.textContent).filter((t) => /^\\d+ updates?$/.test(t)))`)) || 'none';
  const fresh = async () => {
    await oneManager();
    await until(() => evalIn(manager, `document.querySelectorAll('#view .card').length > 0`));
    await sleep(800);  // the list (and its header) has rendered
  };
  await fresh();
  const none0 = await head();
  await worker(`chrome.storage.local.get('item:${liveId}').then((a) => { const it = a['item:${liveId}']; return chrome.storage.local.set({ 'item:${liveId}': { ...it, update: { version: '9.0', code: it.code.replace(/@version(\\s+)\\S+/, '@version$19.0'), checked: Date.now() } } }); }).then(() => 'set')`);
  await evalIn(manager, `(setTimeout(() => location.reload(), 50), 'reload')`);
  await sleep(800);
  await until(() => evalIn(manager, `typeof importFile === 'function'`));
  const one = await until(async () => { const v = JSON.parse(await head()); return v.length === 1 && v[0]; }, 8000);
  check(one === '1 update', `with one update waiting the header shows a "1 update" button (${one || await head()})`);
  const clicked = await evalIn(manager, `(() => { const b = [...document.querySelector('main > .row').querySelectorAll('button')].find((x) => /^\\d+ updates?$/.test(x.textContent)); if (b) b.click(); return b ? 'clicked' : 'none'; })()`);
  const only = await until(() => evalIn(manager, `(() => { const chip = [...document.querySelectorAll('#chips .chip')].find((c) => /^Tweaks with an update/.test(c.title)); const rows = [...document.querySelectorAll('#view .card')]; return chip && chip.getAttribute('aria-pressed') === 'true' && rows.length === 1 && rows[0].querySelector('strong')?.textContent === 'Live fixture' ? 'only' : ''; })()`), 8000);
  const rows = await evalIn(manager, `[...document.querySelectorAll('#view .card strong')].map((s) => s.textContent).join(', ') + '; chips ' + [...document.querySelectorAll('#chips .chip')].map((c) => c.textContent + '=' + c.getAttribute('aria-pressed') + '/' + c.title.slice(0, 12)).join(' ')`);
  check(clicked === 'clicked' && only === 'only', `clicking it turns on the Has-update chip and the list shows only that tweak (click=${clicked} rows=${rows})`);
  await worker(`chrome.storage.local.get('item:${liveId}').then((a) => { const { update, ...it } = a['item:${liveId}']; return chrome.storage.local.set({ 'item:${liveId}': it }); }).then(() => 'cleared')`);
  await fresh();
  const none1 = await head();
  check(none0 === '[]' && none1 === '[]', `with no update waiting there is no header button (before ${none0}, after clearing ${none1})`);
  for (const t of (await tabs()).filter((x) => !x.ghost && x.url.includes('manage.html'))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
  await sleep(400);
};
RUN['p2-tabmenu'] = async () => {
  // The address bar's site menu on the fixture page: (a) "New script for this site…" opens the
  // manager's editor (#new=script&site=) with this page's host in @match; (b) every tweak row has
  // an Edit action, and Edit on Live fixture opens #item=<its id> without switching it.
  // Leaves: no fixture page, manager or connect tab open from this group.
  const closeOurs = async () => {
    for (const t of (await tabs()).filter((t) => !t.ghost && (t.url.startsWith(SITE + '/page') || t.url.includes('manage.html') || t.url.includes('connect.html')))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
    await sleep(400);
  };
  await closeOurs();
  await open(`${SITE}/page`);
  // Live fixture asks about other.localhost on each fresh load: deny it, then come back to the page.
  if (await until(async () => (await list()).some(connectPrompt), 8000)) await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000);
  const pageTab = await until(async () => (await tabs()).find((t) => t.url.startsWith(SITE + '/page')));
  const tw2 = await until(() => sidebar(`ask({cmd:'tab.tweaks',id:${pageTab.id}})`));
  const menu = async () => {
    await sidebar(`ask({cmd:'tab.activate',id:${pageTab.id}})`);
    return until(async () => sidebar(`(async () => { await siteMenu(); await new Promise((r) => setTimeout(r, 400)); const c = document.getElementById('ctx'); return !c.hidden && /Manage site tweaks/.test(c.innerText) ? 'open' : ''; })()`), 25000);
  };
  const ctxClick = (expr) => sidebar(`(() => { const b = ${expr}; if (b) b.click(); return b ? 'clicked' : 'none'; })()`);
  // (a)
  await menu();
  const newBtn = await ctxClick(`[...document.querySelectorAll('#ctx button')].find((b) => b.textContent.trim() === 'New script for this site…')`);
  const newTab = await until(async () => (await tabs()).find((t) => t.url.includes('manage.html#new=script&site=')), 8000);
  const code = newTab ? await until(() => evalIn((x) => x.url.includes('manage.html#new=script&site='), `document.querySelector('textarea.code')?.value || ''`), 8000) : '';
  const matchLine = (code || '').split('\n').find((l) => /@match/.test(l)) || '';
  check(newBtn === 'clicked' && !!newTab && /page\.localhost/.test(matchLine), `"New script for this site…" opens the editor with this site's @match (button=${newBtn} tab=${newTab ? newTab.url.replace(/^.*manage\.html/, 'manage.html') : 'none'} ${matchLine.trim() || 'no @match'})`);
  if (newTab) await sidebar(`ask({cmd:'tab.close',id:${newTab.id}})`);
  await sleep(400);
  // (b)
  await menu();
  const rows = await sidebar(`JSON.stringify([...document.querySelectorAll('#ctx [data-act="tweak"]')].map((b) => ({ id: b.dataset.id, edit: !!document.querySelector('#ctx [data-act="tweakedit"][data-id="' + b.dataset.id + '"]') })))`);
  const rowList = JSON.parse(rows || '[]');
  const live = tw2?.items?.find((i) => i.name === 'Live fixture');
  const editBtn = live ? await ctxClick(`document.querySelector('#ctx [data-act="tweakedit"][data-id="${live.id}"]')`) : 'no item';
  const itemTab = live && await until(async () => (await tabs()).find((t) => t.url.includes(`manage.html#item=${live.id}`)), 8000);
  const after = live ? await worker(`chrome.storage.local.get('item:${live.id}').then((a) => (a['item:${live.id}'] || {}).enabled === ${!!live.enabled})`) : false;
  check(rowList.length > 0 && rowList.every((r) => r.edit) && editBtn === 'clicked' && !!itemTab && after === true, `each tweak row has Edit; Edit opens #item=<id> and doesn't switch the tweak (rows=${rows} edit=${editBtn} tab=${itemTab ? 'opened' : 'none'} unchanged=${after})`);
  await sidebar(`hideCtx()`);
  await closeOurs();
};
RUN['p3-backups'] = async () => {
  // The Backups page: Export all really downloads a v2 file; the picker previews before anything changes.
  const today = new Date().toISOString().slice(0, 10);
  await ensureManager();
  const noImport = await until(() => evalIn(manager, `(() => !document.getElementById('import') && !document.getElementById('file') && !!document.getElementById('backups') ? 'header' : '')()`));
  check(noImport === 'header', 'the header has one Backups button and no Import… button');
  await evalIn(manager, `document.getElementById('backups').click()`);
  const pageUp = await until(() => evalIn(manager, `(() => location.hash === '#backups' && !!document.getElementById('export-all') && !!document.getElementById('bk-file') && document.getElementById('toolbar').hidden && !!document.querySelector('#view .row button') ? 'page' : '')()`));
  check(pageUp === 'page', 'Backups opens the page: Export all + a file picker (bk-file), toolbar hidden');
  const t1 = Date.now();
  await evalIn(manager, `document.getElementById('export-all').click()`);
  const file = await waitBackup(t1);
  check(!!file && file.includes(today), `Export all downloads site-tweaks-backup-<today>.json (${file ? file.split('/').pop() : 'none'})`);
  const parsed = !!file && JSON.parse(readFileSync(file, 'utf8'));
  const items = ((await worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).map((v) => ({ id: v.id, kind: v.kind, position: v.position })))`)) || []).sort((a, b) => a.position - b.position);
  const b = !!parsed && parsed.format === 'roar-site-tweaks' && parsed.version === 2 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(parsed.exported) && parsed.settings && typeof parsed.settings.enabled === 'boolean' && Array.isArray(parsed.items) && parsed.items.length === items.length &&
    parsed.items.every((it, i) => it.id === items[i].id && ['kind', 'code', 'enabled', 'ghost', 'skip', 'position', 'url', 'updateURL', 'requires', 'resources', 'connectAllow', 'vars', 'values'].every((k) => k in it) && !('secret' in it) && !('shareId' in it));
  check(b, 'the downloaded file is a valid v2 export: header, run order, full fields, no secret/shareId');
  const back = await until(async () => {
    await evalIn(manager, `(() => { const btn = [...document.querySelectorAll('#view .row button')].find((b) => b.textContent === 'Back'); if (btn) { btn.click(); return 'back'; } return 'no-back'; })()`);
    await sleep(700);
    return (await evalIn(manager, `(() => location.hash === '' && !document.getElementById('toolbar').hidden ? 'list' : '')()`));
  }, 8000);
  check(back === 'list', 'Back returns to the list');
  // Bulk mode's Export selected keeps working with the same filename pattern (a second file).
  await evalIn(manager, `(() => { [...document.querySelectorAll('#toolbar button')].find((b) => b.textContent === 'Bulk select').click(); return 'bulk'; })()`);
  await until(() => evalIn(manager, `(() => !!document.getElementById('bulk-all') && document.getElementById('bulk-all').disabled === false ? 'bulk-on' : '')()`));
  await evalIn(manager, `(() => { document.getElementById('bulk-all').click(); return 'all'; })()`);
  const t2 = Date.now();
  await evalIn(manager, `(() => { [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Export selected').click(); return 'export'; })()`);
  const file2 = await waitBackup(t2, file);
  await evalIn(manager, `document.getElementById('bulk').click()`);  // bulk off again for later groups
  const p2 = !!file2 && JSON.parse(readFileSync(file2, 'utf8'));
  check(!!p2 && p2.version === 2 && p2.items.length === items.length, `bulk Export selected downloads the same-named file with the selected rows (${file2 ? 'ok' : 'none'})`);
};
RUN['p3-preview'] = async () => {
  // Re-importing the export back into the same profile: every row defaults to Replace (same id).
  await oneManager('#backups');
  const prev = await until(() => evalIn(manager, `(() => location.hash === '#backups' && !!document.getElementById('bk-preview') ? 'on' : '')()`));
  check(prev === 'on', 'the Backups page opens on the #backups route');
  const shown = await evalIn(manager, `fetch('${SITE}/export/latest').then((r) => r.arrayBuffer()).then(previewBackup)`);
  const rowChecks = await evalIn(manager, `(() => { const rows = [...document.querySelectorAll('#bk-row')]; return rows.map((r) => r.textContent); })()`);
  const allReplace = rowChecks.length === (await worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).length)`)) && rowChecks.every((t) => /Replace/.test(t) && /no change/.test(t) && /Site tweaks/.test(t));
  check(allReplace, `previewing the export back: every row Replace (same id) with 'no change' (${rowChecks.length} rows; preview returned ${shown}; ${rowChecks.slice(0, 2).join(' | ')})`);
  const noChangeYet = await worker(`(async () => { const a = await chrome.storage.local.get(null); const items = Object.values(a).filter((v) => v && v.kind); return { count: items.length, liveVisits: (a['values:' + items.find((i) => i.meta?.name === 'Live fixture')?.id] || {}).visits }; })()`);
  check(noChangeYet.count === rowChecks.length, `the preview changes nothing before Apply (still ${noChangeYet.count} items)`);
  // Set one row to Skip, apply the rest: the summary matches what was set.
  const applied = await evalIn(manager, `(() => { const rows = [...document.querySelectorAll('#bk-row')]; const styleRow = rows.find((r) => /Live style/.test(r.textContent)); styleRow.querySelector('input[value=skip]').click(); [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Apply').click(); return 'applied'; })()`);
  check(applied === 'applied', 'one row set to Skip, Apply clicked');
  const sum = await until(() => evalIn(manager, `(() => { const s = document.getElementById('bk-sum'); return s && s.textContent && s.textContent !== 'Applying…' ? s.textContent : ''; })()`));
  const n = rowChecks.length;
  check(sum === `added 0, replaced ${n - 1}, skipped 1, failed 0`, `Apply summary matches what was set (${sum})`);
  const appliedItems = await worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).length)`);
  check(appliedItems === n, `apply kept the count at ${appliedItems} (Replace + Skip, no copies)`);
  // Now the Violentmonkey zip: the 'Shared thing' names are already claimed (VM/TM/Stylus rows), so Add.
  const prevVm = await evalIn(manager, `fetch('${SITE}/backup/violentmonkey-backup.zip').then((r) => r.arrayBuffer()).then(previewBackup)`);
  const vmRows = await evalIn(manager, `(() => { const rows = [...document.querySelectorAll('#bk-row')]; return rows.map((r) => ({ t: r.textContent, add: r.querySelector('input[value=add]').checked, replace: r.querySelector('input[value=replace]').checked, skip: r.querySelector('input[value=skip]').checked })); })()`);
  const vmOk = vmRows.length === 2 && vmRows.every((r) => r.add && !r.replace && !r.skip && /Violentmonkey/.test(r.t));
  check(vmOk, `the Violentmonkey zip preview: rows Add (name+namespace already claimed), source labeled (${vmRows.map((r) => r.t).join(' | ')})`);
  await evalIn(manager, `(() => { const btn = [...document.querySelectorAll('#view .row button')].find((b) => b.textContent === 'Back'); if (btn) btn.click(); return 'back'; })()`);
};
RUN['p3-ghost'] = async () => {
  // A ghost session's copy marks itself with settings.ghost; ghost tabs are hidden from CDP, so the manager is
  // checked in that mode here (the flag set briefly in this scratch profile, then restored): no Backups button,
  // #backups goes back to the list, and the preview refuses.
  await oneManager();
  const before = await worker(`chrome.storage.local.get('settings').then((a) => JSON.stringify(a.settings || {}))`);
  try {
    await worker(`chrome.storage.local.get('settings').then((a) => chrome.storage.local.set({ settings: { ...(a.settings || {}), ghost: { from: 'Test space' } } }))`);
    await sleep(300);
    await evalIn(manager, `location.hash = 'backups'`);
    const g = await until(() => evalIn(manager, `(() => { const b = document.getElementById('backups'); return /ghost copy/.test(document.title) && b && b.hidden && !document.getElementById('bk-file') && location.hash !== '#backups' ? 'hidden' : ''; })()`), 8000);
    const refused = await evalIn(manager, `previewBackup(new ArrayBuffer(2)).then(() => 'ran', (e) => e.message)`);
    check(g === 'hidden' && /off in ghost/.test(refused || ''), `a ghost copy's manager: no Backups button, #backups opens no page, the preview refuses (${g || 'shown'}; ${refused})`);
  } finally {
    await worker(`chrome.storage.local.set({ settings: ${before} })`);
  }
};
RUN['p3-run'] = async () => {
  // Feed the exported-all back in full (everything Replace): the page runs again with restored values.
  await ensureManager();
  const r = await evalIn(manager, `fetch('${SITE}/export/latest').then((r) => r.arrayBuffer()).then(importFile)`);
  const count = await worker(`chrome.storage.local.get(null).then((a) => Object.values(a).filter((v) => v && v.kind).length)`);
  check(r === `added 0, replaced ${count}, skipped 0, failed 0`, `importing the export in full replaces every row (${r})`);
  // The page: open it, the restored Live fixture runs with its stored value (visits was 1, now increments).
  for (const t of (await tabs()).filter((t) => t.url.startsWith(SITE + '/page') || t.url.includes('manage.html') || t.url.includes('connect.html'))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
  await sleep(2500);  // let the debounced sync re-register before the page opens
  await open(`${SITE}/page`);
  const prompt = await until(async () => (await list()).some(connectPrompt), 12000);
  if (prompt) await evalIn(connectPrompt, `document.getElementById('deny').click()`, 2000);
  const visits = await until(async () => { const v = await page(`document.documentElement.dataset.visits || ''`); return v && +v >= 2 ? v : ''; });
  check(!!visits && +visits >= 2, `the re-applied script runs: the page sees its stored visits incremented (${visits})`);
};
RUN['hosta'] = async () => {
  // — hostA: the Add-to-Roar flow, from the command page (real clicks, same tab) —
  // Open http://hostA.localhost/command -> one installable link -> clicking it lands on the
  // install page for save.user.js -> Install installs a new tweak -> Cancel goes back.
  await open(`${HA}/command`);
  const cmdOpen = await until(async () => { const t = (await tabs()).find((x) => (x.url || '').toLowerCase() === `${HA.toLowerCase()}/command`); return t && !t.loading; }, 12000);
  check(!!cmdOpen, 'hostA command page opens');
  await evalIn((x) => x.url === `${HA}/command`, `document.getElementById('go').click()`);
  const flow = (x) => x.type === 'page' && x.url.startsWith(`chrome-extension://${ID}/install.html`);
  const installShown = await until(async () => (await evalIn(flow, `document.title`)) === 'Install Save flow');
  check(!!installShown, 'clicking the .user.js link opens the install page with its name');
  await evalIn(flow, `document.getElementById('install').click()`);
  const doneInstall = await until(async () => { const s = await evalIn(flow, `document.getElementById('status').textContent`); return /Installed/.test(s || '') && s; }, 12000);
  check(!!doneInstall, `Install installs the tweak (${doneInstall})`);
  sf = await until(async () => { const id = await worker(`(async () => { const all = await chrome.storage.local.get(null); const it = Object.values(all).find((v) => v?.meta?.name === 'Save flow'); return it ? it.id : ''; })()`); return id || undefined; });
  const allNow = await worker(`chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('item:')).length)`);
  check(!!sf && allNow === 8, `installed as a new tweak alongside the six imported and the two installed (${allNow})`);
  await evalIn(flow, `document.getElementById('cancel').click()`);
  const closed = await until(async () => { const t = (await tabs()).find((x) => x.url === `${HA}/command`); return t && !t.loading && t; }, 8000);
  check(!!closed, 'Cancel goes back to the command page (no install page left open)');
};
RUN['editor'] = async () => {
  // The editor (defect: Back could silently vanish an unsaved edit). Open #edit=<sf>:
  // type a marker (native setter so the dirty flag trips) -> Back -> the guard dialog must
  // name the unsaved edit; Save -> saved; reopen is clean. And two "new" scripts with the
  // same default name must be two items, not one replacing the other.
  // Close leftover manager tabs so the guard flow has exactly one tab to match on.
  await worker(`(async () => { const ts = await chrome.tabs.query({ url: 'chrome-extension://${ID}/manage.html*' }); for (const t of ts) await chrome.tabs.remove(t.id); return 'closed'; })()`);
  await sleep(600);
  await open(`chrome-extension://${ID}/manage.html#edit=${sf}`);
  await until(() => evalIn(editor, `!!document.querySelector('#view textarea')`));
  const markerSet = await evalIn(editor, `(() => { const ta = document.querySelector('#view textarea');
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    set.call(ta, ta.value + ' // MARK-A-913'); ta.dispatchEvent(new Event('input', { bubbles: true })); return 'set'; })()`);
  check(markerSet === 'set', 'editor marker typed');
  await evalIn(editor, `(() => { [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Back').click(); return 'b'; })()`);
  const guardText = await until(async () => (await evalIn(editor, `(() => { const dl = [...document.querySelectorAll('dialog')].find((d) => d.open); return dl && /unsaved/i.test(dl.textContent || '') ? dl.textContent.slice(0, 60) : ''; })()`)), 8000);
  check(!!guardText, `Back on an unsaved edit raises a guard naming it (${guardText})`);
  await evalIn(editor, `(() => { const dl = [...document.querySelectorAll('dialog')].find((d) => d.open);
    const b = dl && [...dl.querySelectorAll('button')].find((x) => /^save/i.test((x.textContent || '').trim())); if (b) b.click(); })()`);
  const sfCode = await until(async () => (await worker(`(async () => { const it = (await chrome.storage.local.get('item:${sf}'))['item:${sf}']; return it && it.code.includes('MARK-A-913') ? 'saved' : ''; })()`)), 8000);
  check(sfCode === 'saved', "the guard's Save keeps the marker");
  const closedGuard = await until(async () => await evalIn(editor, `(() => [...document.querySelectorAll('dialog')].some((d) => d.open) ? 'open' : 'closed')()`) === 'closed', 5000);
  check(!!closedGuard, 'the guard closes after saving');
};
RUN['two-new'] = async () => {
  await evalIn(manager, `location.hash = ''`);
  await sleep(400);
  // Two new scripts, same default name: two items (new is always new, never a replace).
  await evalIn(manager, `location.hash = 'new=script&site=http%3A%2F%2Fhosta.localhost%3A${sitePort}%2Fcommand'`);
  await until(() => evalIn(manager, `(() => { const ta = document.querySelector('#view textarea'); return !!ta && ta.value.includes('hosta.localhost:' + ${sitePort}); })()`), 8000);
  await evalIn(manager, `(() => { [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Save').click(); })()`);
  await sleep(1500);
  await evalIn(manager, `location.hash = ''`);
  await sleep(600);
  await evalIn(manager, `location.hash = 'new=script&site=http%3A%2F%2Fhosta.localhost%3A${sitePort}%2Fcommand'`);
  await until(() => evalIn(manager, `!!document.querySelector('#view textarea')`), 8000);
  await evalIn(manager, `(() => { [...document.querySelectorAll('#view button')].find((b) => b.textContent === 'Save').click(); })()`);
  await sleep(1500);
  const twoNew = await until(async () => { const n = await worker(`(async () => { const all = await chrome.storage.local.get(null); return Object.values(all).filter((v) => v?.meta?.name === 'New script').length; })()`); return n >= 2 ? n : undefined; }, 8000);
  check(twoNew >= 2, `two new scripts with the same default name are two items (${twoNew})`);
  await evalIn((x) => (x.url || '').toLowerCase() === `${HA.toLowerCase()}/command`, `location.reload()`);
  const hostRuns = await until(async () => { const t = (await tabs()).find((x) => x.url === `${HA}/command` && !x.loading && x.title === 'flow /command'); return !!t; }, 15000);
  check(!!hostRuns, 'the installed hostA tweak runs (command page title rewritten)');
};
RUN['hop'] = async () => {
  await ensureManager();
  // @connect redirect (defect 6): the redir fixture asks an allowed host that 302s to
  // hop.localhost, outside @connect. The hop is a new host: it must prompt like any other
  // (naming the hop host), and a denied hop must never be reached.
  await evalIn(editor, `fetch('${SITE}/zip/redir.zip').then((r) => r.arrayBuffer()).then(importFile)`);
  await sleep(800);
  await open(`${SITE}/redirhost`);
  const hopPrompt = await until(async () => {
    const q = await evalIn((x) => x.url.startsWith(`chrome-extension://${ID}/connect.html`), `document.getElementById('q') ? document.getElementById('q').textContent : ''`);
    return /hop\.localhost/.test(q || '') ? q : '';
  }, 12000);
  check(!!hopPrompt, `the redirect hop to a host outside @connect asks the person (${hopPrompt})`);
  await evalIn((x) => x.url.startsWith(`chrome-extension://${ID}/connect.html`), `document.getElementById('deny').click()`, 2000);
  const redirState = await until(async () => (await evalIn((x) => x.url === `${SITE}/redirhost`, `document.documentElement.dataset.redir || ''`)), 12000);
  const hopReached = await apiHits();
  check(/^error/.test(redirState) && !hopReached.some((h) => h.startsWith('hop.localhost')), `denied hop: the request never reached hop.localhost (${redirState}; hits ${JSON.stringify(hopReached)})`);
};
RUN['main'] = async () => {
  await ensureManager();
  // MAIN world (defect 1): a @grant none script must get no bridge at all, and nothing a page
  // dispatches can fire a download. Import the two main-world fixtures and count the worker's
  // registrations; then open the mainprobe page, which dispatches guessed :out events
  // (nothing listens -> nothing downloads) and reports through its title.
  const bridges0 = await worker(`chrome.userScripts.getScripts().then((rs) => rs.filter((r) => r.id.endsWith('-bridge')).length)`);
  await evalIn(manager, `fetch('${SITE}/zip/main-world.zip').then((r) => r.arrayBuffer()).then(importFile)`);
  await sleep(800);
  const bAfter = await worker(`chrome.userScripts.getScripts().then((rs) => { const mine = rs.filter((r) => r.id.endsWith('-bridge') && (r.matches || []).some((m) => /mainprobe|maindl/.test(m))); return JSON.stringify(mine.map((r) => r.id.endsWith('-bridge') && (r.matches || []).some((x) => /mainprobe/.test(x)) ? 'probe' : 'dl')); })`);
  check(bAfter === '["dl"]', `@grant none script gets no bridge; the granted one gets exactly one (${bAfter})`);
  await open(MP);
  const mpTitle = await until(async () => { const t = (await tabs()).find((x) => sameUrl(x.url, MP) && !x.loading && /^MAIN /.test(x.title || '')); return t ? t.title : undefined; }, 25000);
  check(mpTitle === 'MAIN none', `mainprobe page: nothing to answer, no forged download (${mpTitle})`);
  // The download round trip for the granted script: GM_download through its bridge really lands.
  await open(MD);
  const mdTitle = await until(async () => { const t = (await tabs()).find((x) => sameUrl(x.url, MD) && !x.loading && /^MAINDL /.test(x.title || '')); return t ? t.title : undefined; }, 25000);
  check(mdTitle === 'MAINDL called', `maindl: the bridge exists and its GM_download lands (${mdTitle})`);
  const landed = await new Promise((ok) => {
    const roots = [data, join(homedir(), 'Downloads')];
    const t0 = Date.now(); const walk = () => {
      const scan = (dir) => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.isFile() && /^maindl(\s*\(\d+\))?\.bin$/.test(e.name)) return join(dir, e.name); if (e.isDirectory() && !/Cache|Code Cache/i.test(e.name)) { const r = scan(join(dir, e.name)); if (r) return r; } } return null; };
      for (const r of roots) { const f = scan(r); if (f) return ok(f); }
      if (Date.now() - t0 > 12000) return ok(null); setTimeout(walk, 1000);
    }; walk();
  });
  const dls = await sidebar('ask({cmd: "downloads.list"})');
  check(!!landed && statSync(landed).size > 0, `the downloaded file is on disk (${landed}); downloads ${JSON.stringify(dls)}`);
};
RUN['hostb'] = async () => {
  // hostB flow: the hosted page reports its real hostname and port through the tab title.
  await open(HB);
  const hostB = await until(async () => { const t = (await tabs()).find((x) => x.url.startsWith(HB)); return t && !t.loading && t.title === `HostB: hostb.localhost:${sitePort}` ? t.title : undefined; }, 15000);
  check(!!hostB, `hostB shows its real name and port (${hostB})`);
};
RUN['reimport'] = async () => {
  await ensureManager();
  // Re-importing the same backup makes copies, not merges (defect: two entries with the same
  // name both run on their own pages). Import the Violentmonkey backup a second time. And a
  // whole backup, however many items, causes ONE re-registration (debounced, bookkeeping skipped).
  const syncCount = () => worker(`chrome.storage.session.get('syncCount').then((v) => v.syncCount || 0)`);
  const sync0 = await syncCount();
  const countBefore = await worker(`chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('item:')).length)`);
  const again = await evalIn(manager, `fetch('${SITE}/backup/violentmonkey-backup.zip').then((r) => r.arrayBuffer()).then(importFile)`);
  await sleep(3000);
  const countAfter = await worker(`chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('item:')).length)`);
  const sync1 = await syncCount();
  check(again === 'added 2, replaced 0, skipped 0, failed 0' && countAfter === countBefore + 2, `re-import creates 2 copies, no merge (${again}; count ${countBefore} -> ${countAfter})`);
  check(sync1 === sync0 + 1, `importing the backup causes one sync, not one per item (${sync0} -> ${sync1})`);
};
RUN['ghost-off'] = async () => {
  // Ghost tabs: the space's scripts are off there (its copy lists them, off), and nothing installs.
  const count = () => worker(`chrome.storage.local.get(null).then((all) => Object.keys(all).filter((k) => k.startsWith('item:')).length)`);
  const before = await count();
  await ghostOpen(SITE + '/page');
  const ghost = await until(async () => (await tabs()).find((t) => t.ghost && t.url.startsWith(SITE)), 10000);
  await sleep(4000);  // The ghost profile's hidden setup step.
  await ghostOpen(SITE + '/fixture.user.js');
  await sleep(2500);
  const gts = (await tabs()).filter((t) => t.ghost);
  const raw = gts.find((t) => t.url.endsWith('.user.js') || /install\.html/.test(t.url));
  check(ghost && gts.length === 2 && raw && (raw.url.endsWith('.user.js') || raw.title === 'Can\'t install in a ghost tab') && (await count()) === before,
    `ghost tabs: a .user.js link installs nothing (${gts.map((t) => `${t.url} "${t.title}"`).join(', ')})`);
  check(ghost && (await tabs()).find((t) => t.id === ghost.id)?.title === 'start:none', 'ghost tabs: the space\'s scripts don\'t run there by default');
  await closeGhosts();
};
RUN['ghost'] = async () => {
  await ensureManager();
  // "Run in ghost tabs": a ghost fixture with a value stored in the space.
  const gstate = async (match) => { const t = (await tabs()).filter(match); return t.length && t.every((x) => x.title?.startsWith('marker:')) ? t.map((x) => x.title).join() : undefined; }
  await evalIn(manager, `import('./lib/store.js').then((s) => s.installScript(${JSON.stringify(GHOST_SCRIPT)}, { url: '${GSITE}/ghost.user.js' })).then((it) => it.id)`);
  await sleep(1000);  // let the debounced sync land before the space tab opens
  await open(`${GSITE}/g?set=space1`);
  const gspace = await until(async () => { const t = (await tabs()).find((x) => !x.ghost && x.url.startsWith(GSITE)); return t && !t.loading && t.title === 'marker:space1' ? t.title : ''; }, 15000);
  check(gspace === 'marker:space1', `ghost fixture runs in a space tab and stores a value (${gspace})`);
  await ghostOpen(`${GSITE}/g`);
  const offTitle = await until(async () => (await tabs()).find((t) => t.ghost && t.url.startsWith(GSITE) && !t.loading && t.title === 'plain')?.title, 15000);
  await sleep(2000);
  const stillOff = (await tabs()).find((t) => t.ghost && t.url.startsWith(GSITE))?.title;
  check(offTitle === 'plain' && stillOff === 'plain', `switch off: the script doesn't run in a ghost tab (${stillOff})`);
  await closeGhosts();

  // Switch it on in the item page's Info tab (the real checkbox; the list rows have none now).
  const gId = await until(async () => worker(`(async () => { const all = await chrome.storage.local.get(null); const it = Object.values(all).find((v) => v?.meta?.name === 'Ghost fixture'); return it ? it.id : ''; })()`));
  await evalIn(manager, `location.hash = 'item=${gId}&tab=info'`);
  const switched = await until(() => evalIn(manager, `(() => { const box = [...document.querySelectorAll('#view label')].find((l) => l.textContent.includes('Run in ghost tabs'))?.querySelector('input'); if (!box) return false; if (!box.checked) box.click(); return true; })()`));
  await sleep(500);
  const flag = await worker(`chrome.storage.local.get(null).then((all) => { const it = Object.values(all).find((v) => v?.meta?.name === 'Ghost fixture'); return it.ghost === true && (Object.values(all).find((v) => v?.meta?.name === 'Live fixture')?.ghost ?? false) === false; })`);
  check(switched && flag === true, 'the manager\'s "Run in ghost tabs" switch is stored with that script only');
  await shot('6-manager-ghost-switch', manager);
  // What the space has registered: a ghost session must never clear or replace it (on Mac its copy shares the
  // space's chrome.userScripts registry, so it runs its copies per tab instead).
  const registry = () => worker(`chrome.userScripts.getScripts().then((r) => JSON.stringify(r.map((x) => [x.id, x.js.map((j) => j.code || j.file)]).sort()))`);
  const regBefore = await registry();
  const t0 = Date.now();
  await ghostOpen(`${GSITE}/g`);
  const seen = await until(() => gstate((t) => t.ghost && t.url.startsWith(GSITE)), 20000);
  check(seen === 'marker:space1', `switch on: the copy runs in the ghost tab and sees the space's GM value (${seen}, ${Date.now() - t0} ms incl. opening)`);
  await ghostOpen(`${GSITE}/g?set=ghost2`);
  const both = await until(async () => { const v = await gstate((t) => t.ghost && t.url.startsWith(GSITE)); return v?.split(',').includes('marker:ghost2') && v; });
  check(!!both, `GM_setValue works in the ghost copy (${both})`);
  await ghostOpen(`${GSITE}/g?again`);
  const kept = await until(async () => (await tabs()).find((t) => t.ghost && t.url.endsWith('?again'))?.title?.startsWith('marker:') && (await tabs()).find((t) => t.ghost && t.url.endsWith('?again')).title);
  check(kept === 'marker:ghost2', `and the ghost session keeps it while it lasts (${kept})`);
  const regDuring = await registry();
  check(!!regBefore && regDuring === regBefore && regBefore.includes('space1') && !regBefore.includes('ghost2'), `the space's registered scripts stay as they were while the ghost copy runs (${regBefore === regDuring ? 'same' : 'changed'})`);
  await ghostOpen(SITE + '/page');
  const other = await until(async () => { const t = (await tabs()).find((x) => x.ghost && x.url === SITE + '/page' && !x.loading); return t && t.title !== t.url ? t.title : ''; }, 10000);
  await sleep(1500);
  const otherNow = (await tabs()).find((x) => x.ghost && x.url === SITE + '/page')?.title;
  check(other === 'start:none' && otherNow === 'start:none', `a space script not set to run in ghost tabs stays out of a seeded ghost session (${otherNow})`);
  const normal = (await tabs()).find((t) => !t.ghost && t.url.startsWith(GSITE));
  await evalIn((x) => x.type === 'page' && x.url.startsWith(GSITE), `location.href = '${GSITE}/g?reload'`);
  const back = await until(async () => (await tabs()).find((t) => t.id === normal.id && t.url.endsWith('?reload'))?.title?.startsWith('marker:') && (await tabs()).find((t) => t.id === normal.id).title);
  const spaceValues = await worker(`chrome.storage.local.get(null).then((all) => { const it = Object.values(all).find((v) => v?.meta?.name === 'Ghost fixture'); return JSON.stringify(all['values:' + it.id]); })`);
  check(back === 'marker:space1' && spaceValues === '{"k":"space1"}', `a ghost GM_setValue never reaches the space (tab ${back}, stored ${spaceValues})`);
  // The ghost copy's own pages: marked as a copy, and no installs.
  await ghostOpen(`chrome-extension://${ID}/manage.html`);
  const mgr = await until(async () => (await tabs()).find((t) => t.ghost && t.url.includes('manage.html') && t.title !== t.url && !t.loading)?.title);
  const spaceName = (await sidebar(`ask({cmd:'state'})`))?.spaces?.[0]?.name || 'your space';
  check(mgr === `Site tweaks: ghost copy from ${spaceName}`, `the ghost copy's manager says it is a copy, and of which space (${mgr})`);
  await ghostOpen(`${SITE}/fixture.user.js`);
  const inst = await until(async () => (await tabs()).find((t) => t.ghost && t.url.includes('install.html') && /ghost/.test(t.title || ''))?.title);
  check(inst === 'Can\'t install in a ghost tab', `installing is refused in a ghost tab (${inst})`);
  const liveVisible = (await list()).filter((x) => x.url.startsWith(GSITE) || x.url.includes('ghost.html'));
  check(liveVisible.every((x) => !x.url.includes('ghost.html')) && liveVisible.length === 1, `CDP sees neither the ghost tabs nor the hidden seed pages (${liveVisible.map((x) => x.url).join(', ')})`);
  await closeGhosts();
  await ghostOpen(`${GSITE}/g`);
  const fresh = await until(() => gstate((t) => t.ghost && t.url.startsWith(GSITE)), 20000);
  check(fresh === 'marker:space1', `a new ghost session starts from the space's copy again (${fresh})`);
  // A ghost tab opened right as the last one closes: Chromium can hand the new session the old off-the-record
  // profile, with the last session's copy and values still in memory. It must be seeded again from the space.
  await ghostOpen(`${GSITE}/g?set=ghost3`);
  const third = await until(async () => { const v = await gstate((t) => t.ghost && t.url.startsWith(GSITE)); return v?.split(',').includes('marker:ghost3') && v; });
  for (const t of (await tabs()).filter((x) => x.ghost)) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`);
  await ghostOpen(`${GSITE}/g?quick`);
  const quick = await until(async () => { const t = (await tabs()).find((x) => x.ghost && x.url.endsWith('?quick') && !x.loading); return t && t.title !== t.url ? t.title : ''; }, 20000);
  check(!!third && quick === 'marker:space1', `a ghost tab opened as the last one closes runs the copy again, with the space's values (${third}; ${quick})`);
  await closeGhosts();
  await sleep(4000);
  const regAfter = await registry();
  check(regAfter === regBefore, `after the ghost sessions the space's registered scripts are unchanged (${regAfter === regBefore ? 'same' : regAfter?.slice(0, 120)})`);
  await open(SITE + '/page?after-ghost');
  const spaceRuns = await until(async () => { const t = (await tabs()).find((x) => !x.ghost && x.url.endsWith('?after-ghost') && !x.loading); return t && t.title !== t.url && t.title !== 'start:none' ? t.title : ''; }, 10000);
  check(!!spaceRuns, `and the space's own scripts still run in its tabs (${spaceRuns})`);
};
RUN['ghost-menu'] = async () => {
  // A space script not set to run in ghost tabs: off in a ghost tab, but listed in its site menu, where the
  // person turns it on for that ghost session only. The space's own copy (items, values, registry) never changes.
  await closeGhosts();
  await ensureManager();
  const gmId = await evalIn(manager, `import('./lib/store.js').then((s) => s.installScript(${JSON.stringify(GMENU_SCRIPT)}, { url: '${GMSITE}/gmenu.user.js', fresh: true })).then((it) => it.id)`);
  await sleep(1000);  // the debounced sync
  await open(`${GMSITE}/g?set=space`);
  const sp = await until(async () => { const t = (await tabs()).find((x) => !x.ghost && x.url.startsWith(GMSITE)); return t && !t.loading && t.title === 'gm:space' ? t.title : ''; }, 15000);
  check(sp === 'gm:space', `the menu fixture runs in a space tab and stores a value there (${sp})`);
  const spaceData = () => worker(`chrome.storage.local.get(null).then((a) => JSON.stringify(Object.keys(a).sort().map((k) => [k, a[k]])))`);
  const registry = () => worker(`chrome.userScripts.getScripts().then((r) => JSON.stringify(r.map((x) => [x.id, x.js.map((j) => j.code || j.file)]).sort()))`);
  const [dataBefore, regBefore] = [await spaceData(), await registry()];
  const ghostTab = (pred) => until(async () => { const t = (await tabs()).find((x) => x.ghost && pred(x) && !x.loading); return t && t.title !== t.url ? t : null; }, 20000);

  await ghostOpen(`${GMSITE}/g`);
  const g = await ghostTab((x) => x.url === `${GMSITE}/g`);
  await sleep(1500);
  check(g && (await tabs()).find((x) => x.id === g.id)?.title === 'plain', `it is off in a ghost tab by default (${g?.title})`);
  await sidebar(`ask({cmd:'tab.activate',id:${g?.id}})`);
  check(await until(() => sidebar(`!document.getElementById('site').hidden || ''`), 5000) === true, 'a ghost tab has the address bar\'s site menu');
   // Wake the session's copy: its manager is an extension page in the ghost context, and until
   // it runs there the space's worker answers the tab's tweaks queries.
   const wake = async () => { await sidebar(`ask({cmd:'tab.tweaks',id:${g?.id},what:'manage'})`); await sleep(800); await sidebar(`ask({cmd:'tab.activate',id:${g?.id}})`); };
   await wake();
   // The ghost copy settles after its seed: its list can first show the space's script still
   // switched on, or answer from the space's worker while the session's copy has not taken
   // over. Poll for the off state, and reopen the session once before failing.
   let gtw, row;
   const offList = () => until(async () => { const r = await sidebar(`ask({cmd:'tab.tweaks',id:${g?.id}})`); return r?.items?.some((i) => i.id === gmId && i.enabled === false) && r?.enabled === true ? r : null; }, 20000);
   for (let attempt = 0; attempt < 2; attempt++) {
     gtw = await offList();
     if (gtw) break;
     if (attempt) break;
     await closeGhosts();
     await ghostOpen(`${GMSITE}/g`);
     g = await ghostTab((x) => x.url === `${GMSITE}/g`);
     await sleep(1500);
     await sidebar(`ask({cmd:'tab.activate',id:${g?.id}})`);
     await wake();
   }
   row = gtw?.items?.find((i) => i.id === gmId);
  check(row?.enabled === false && gtw?.enabled === true, `the ghost tab's Site tweaks list the space's script, off (${JSON.stringify(gtw?.items)})`);
  const menu = await until(async () => { const t = await sidebar(`(async () => { await siteMenu(); await new Promise((r) => setTimeout(r, 400)); return document.getElementById('ctx').innerText; })()`); return /Ghost menu fixture/.test(t || '') ? t : ''; }, 15000);
  check(!!menu && /this ghost session/.test(menu) && /Manage site tweaks/.test(menu) && !/New script for this site/.test(menu) && !/Allow pop-ups/.test(menu),
    `the ghost tab's site menu shows the script to switch, for this session (${(menu || '').replace(/\n/g, ' | ')})`);
  await shot('7-ghost-site-menu', (x) => x.url.includes('sidebar.html'));
  // Switch it on in the real menu: the ghost tab reloads and the script runs there, without the space's stored value.
  const clicked = await sidebar(`(() => { const b = document.querySelector('#ctx [data-act="tweak"][data-id="${gmId}"]'); if (b) b.click(); return !!b; })()`);
  const on = await until(async () => { const t = (await tabs()).find((x) => x.id === g?.id); return t && !t.loading && t.title?.startsWith('gm:') ? t.title : ''; }, 15000);
  check(clicked && on === 'gm:none', `switched on from the menu, it runs in the ghost tab, without the space's stored data (${on})`);
  await ghostOpen(`${GMSITE}/g?set=ghost1`);
  const set = (await ghostTab((x) => x.url.endsWith('?set=ghost1') && x.title?.startsWith('gm:')))?.title;
  check(set === 'gm:ghost1', `it runs in the session's other ghost tabs too, and GM_setValue works there (${set})`);
  const after = await until(async () => { const r = await sidebar(`ask({cmd:'tab.tweaks',id:${g?.id}})`); return r?.items?.find((i) => i.id === gmId); });
  check(after?.enabled === true, 'the ghost tab\'s menu shows it on');
  // Manage opens the ghost copy's manager in a ghost tab: never a space tab, whose address would carry the ghost page's.
  const known = new Set((await tabs()).map((t) => t.id));
  await sidebar(`(async () => { await siteMenu(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('#ctx [data-act="tweaksmanage"]')?.click(); return 1; })()`);
  const mgr = await until(async () => { const t = (await tabs()).find((x) => !known.has(x.id) && x.url.includes('manage.html')); return t && /^Site tweaks/.test(t.title || '') ? t : null; }, 10000);
  check(mgr?.ghost === true && /^Site tweaks: ghost copy/.test(mgr.title) && !(await tabs()).some((t) => !t.ghost && t.url.includes('manage.html') && /gmenu/.test(decodeURIComponent(t.url))),
    `Manage opens the ghost copy's manager in a ghost tab (${mgr?.ghost ? 'ghost' : 'space'} "${mgr?.title}")`);
  // Nothing of it reached the space.
  check(await spaceData() === dataBefore, 'the space\'s stored items, switches and values are unchanged');
  check(await registry() === regBefore, 'the space\'s registered scripts are unchanged');
  const spaceTab = (await tabs()).find((t) => !t.ghost && t.url.startsWith(GMSITE));
  await sidebar(`ask({cmd:'tab.activate',id:${spaceTab.id}})`);
  await evalIn((x) => x.type === 'page' && x.url.startsWith(GMSITE), `location.href = '${GMSITE}/g?space-again'`);
  const back = await until(async () => { const t = (await tabs()).find((x) => x.id === spaceTab.id && x.url.endsWith('?space-again') && !x.loading); return t?.title?.startsWith('gm:') ? t.title : ''; });
  check(back === 'gm:space', `the space tab still sees its own value (${back})`);
  // The switch went with the session: a new one starts with the script off again.
  await closeGhosts();
  await ghostOpen(`${GMSITE}/g?new-session`);
  const fresh = await ghostTab((x) => x.url.endsWith('?new-session'));
  await sleep(1500);
  const freshNow = (await tabs()).find((x) => x.id === fresh?.id)?.title;
  check(freshNow === 'plain', `a new ghost session starts with it off again (${freshNow})`);
  await closeGhosts();
};
for (const g of GROUPS) if (!RUN[g.name]) throw new Error(`no RUN for ${g.name}`);

try {
  for (const g of GROUPS) {
    if (!selected.has(g.name)) continue;
    console.log(`== ${g.name}`);
    await RUN[g.name]();
  }
} catch (e) {
  check(false, 'test threw: ' + (e.stack || e));
} finally {
  await done();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);