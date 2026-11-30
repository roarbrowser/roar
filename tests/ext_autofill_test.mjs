// What a password manager (Bitwarden) needs from Roar, with a probe extension that asks Chromium what Bitwarden asks.
// - "The current window" in its service worker is the tab Roar shows (src/ext_shown_shim.h). Bitwarden's ⇧⌘L fills
//   the active tab of the current window and its inline menu opens in, and loads logins for, that same tab; Chromium
//   answered with whichever tab window was last activated, so a tab shown while Roar was behind, or a background tab
//   a DevTools client brought to front (Page.bringToFront, Target.activateTarget), took the fill.
// - An extension shortcut typed while Roar's sidebar has the keyboard reaches the shown tab (src/ext_shortcut.h);
//   a key no extension uses stays with the sidebar.
// - Content scripts reach cross-origin and late iframes, scripting.executeScript({allFrames}) about:blank and srcdoc
//   frames too, and an inline menu (a web-accessible chrome-extension:// iframe in a closed shadow root) connects
//   to the worker with the right tab.
// - The shim comes back in a restarted worker.
// Headless scratch Roar; the probe reports to this script's web server.
// Usage: node tests/ext_autofill_test.mjs <Roar binary>
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const reports = [];
const pages = {
  '/a': '<title>A</title><form><input name=u autocomplete=username><input type=password name=p></form>',
  '/b': '<title>B</title><form><input name=u><input type=password name=p></form>',
  '/frames': `<title>frames</title><iframe src="http://localhost:PORT/inner"></iframe><iframe src="/inner"></iframe>
<iframe srcdoc="<input type=password>"></iframe><iframe id=blank></iframe>
<script>document.getElementById('blank').contentDocument.body.innerHTML = '<input type=password>';
setTimeout(() => { const f = document.createElement('iframe'); f.src = '/inner?late'; document.body.appendChild(f); }, 500);</script>`,
  '/inner': '<title>inner</title><input type=password>',
  '/menu': '<title>menu</title><input type=password id=p>',
};
const web = createServer((req, res) => {
  if (req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    return req.on('end', () => { try { reports.push(JSON.parse(body)); } catch {} res.end('ok'); });
  }
  res.setHeader('content-type', 'text/html');
  res.end((pages[req.url.split('?')[0]] ?? `<title>${req.url.slice(1)}</title>${req.url}`).replace('PORT', String(web.address().port)));
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const ext = realpathSync(mkdtempSync(join(tmpdir(), 'roar-autofill-ext-')));
writeFileSync(join(ext, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'Autofill probe', version: '1.0',
  permissions: ['tabs', 'scripting', 'webNavigation'], host_permissions: ['http://*/*'],
  background: { service_worker: 'sw.js' },
  commands: { autofill_login: { suggested_key: { default: 'Ctrl+Shift+L' }, description: 'Fill' } },
  content_scripts: [{ matches: ['http://*/*'], js: ['cs.js'], all_frames: true, run_at: 'document_start' }],
  web_accessible_resources: [{ resources: ['menu.html'], matches: ['http://*/*'] }],
}));
const report = `const report = (r) => fetch(${JSON.stringify(site + '/report')}, { method: 'POST', body: JSON.stringify(r) }).catch(() => {});`;
writeFileSync(join(ext, 'sw.js'), `${report}
globalThis.frames_ = [];
globalThis.menus = [];
chrome.runtime.onMessage.addListener((m, s) => { if (m.frame) frames_.push({ tab: s.tab && s.tab.id, frameId: s.frameId, url: m.frame }); });
// Bitwarden's way: the command's own tab argument is ignored, the current window's active tab is filled.
chrome.commands.onCommand.addListener(async (command, tab) => {
  const cur = await chrome.tabs.query({ active: true, windowId: chrome.windows.WINDOW_ID_CURRENT });
  report({ kind: 'command', command, tab: tab && tab.url, current: cur[0] && cur[0].url });
});
chrome.runtime.onConnect.addListener((port) => {
  const m = { name: port.name, tab: port.sender.tab && port.sender.tab.url, frameId: port.sender.frameId, url: port.sender.url, acked: false };
  menus.push(m);
  port.onMessage.addListener((msg) => { if (msg === 'ack') m.acked = true; });
  port.postMessage('hello');
});
globalThis.who = async () => {
  const url = (t) => t && t[0] && t[0].url;
  const cb = (f) => new Promise((ok) => f(ok));
  const winUrl = async (w) => (w && w.id !== undefined ? url(await chrome.tabs.query({ windowId: w.id })) : 'no window');
  return {
    query: url(await chrome.tabs.query({ active: true, windowId: chrome.windows.WINDOW_ID_CURRENT })),
    currentWindow: url(await cb((f) => chrome.tabs.query({ active: true, currentWindow: true }, f))),
    lastFocusedWindow: url(await chrome.tabs.query({ active: true, lastFocusedWindow: true })),
    getCurrent: await winUrl(await chrome.windows.getCurrent()),
    getLastFocused: await winUrl(await cb((f) => chrome.windows.getLastFocused(f))),
    getCURRENT: await winUrl(await chrome.windows.get(chrome.windows.WINDOW_ID_CURRENT)),
  };
};
`);
// The inline menu: Bitwarden puts its menu into the page as a chrome-extension:// iframe in a closed shadow root.
writeFileSync(join(ext, 'cs.js'), `chrome.runtime.sendMessage({ frame: location.href });
if (window === top && location.pathname === '/menu') addEventListener('DOMContentLoaded', () => {
  const host = document.createElement('probe-menu');
  const f = document.createElement('iframe');
  f.src = chrome.runtime.getURL('menu.html');
  host.attachShadow({ mode: 'closed' }).appendChild(f);
  document.body.appendChild(host);
});`);
writeFileSync(join(ext, 'menu.html'), '<title>menu</title><script src="menu.js"></script>');
writeFileSync(join(ext, 'menu.js'), `const p = chrome.runtime.connect({ name: 'menu' }); p.onMessage.addListener((m) => { if (m === 'hello') p.postMessage('ack'); });`);

const r = await launch({ bin, args: ['--load-extension=' + ext] });
const sidebar = r.cdp.sidebar;
const extId = [...createHash('sha256').update(ext).digest('hex').slice(0, 32)].map((c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('');
const W = 'worker:' + extId;
const open = (path) => sidebar(`ask({cmd:'run',id:${JSON.stringify('open:' + site + path)}})`);
const shownUrl = async () => { const s = await sidebar(`ask({cmd:'state'})`); return (s?.tabs || []).find((t) => t.active)?.url; };
const who = () => r.cdp.evaluate(W, 'who()');
const allAre = (w, url) => !!w && Object.values(w).every((u) => u === url);
const page = (path) => (x) => x.type === 'page' && x.url === site + path;
// A key press the way the person makes one (CDP needs the native key code for Roar to see it): ⇧⌘<letter>.
const NATIVE = { L: 37, U: 32 };
const press = async (target, letter) => {
  for (const type of ['rawKeyDown', 'keyUp'])
    await r.cdp.send(target, 'Input.dispatchKeyEvent', { type, modifiers: 12, windowsVirtualKeyCode: letter.charCodeAt(0), nativeVirtualKeyCode: NATIVE[letter], key: letter.toLowerCase(), code: 'Key' + letter });
};
const commands = () => reports.filter((x) => x.kind === 'command');

let browserWs;
try {
  await r.cdp.waitFor('sidebar');
  check(!!(await until(async () => (await r.cdp.list()).some((t) => t.type === 'service_worker' && t.url.includes(extId)))), 'the probe extension loaded');
  await sleep(1500);
  await open('/a');
  await sleep(800);
  await open('/b');
  check(!!(await until(async () => allAre(await who(), site + '/b'))), `the current window is the tab just opened (${JSON.stringify(await who())})`);

  // Roar is never the front app here, like Roar behind another app: Chromium's own answer stays on an older tab.
  const tabs = (await sidebar(`ask({cmd:'state'})`)).tabs;
  await sidebar(`ask({cmd:'tab.activate',id:${tabs.find((t) => t.url === site + '/a').id}})`);
  check(!!(await until(async () => allAre(await who(), site + '/a'))), `a tab shown while Roar is behind is the current window (${JSON.stringify(await who())})`);

  // A DevTools client (an agent) opens a background tab and brings it to front: the person still sees /a.
  const token = readFileSync(join(r.cdp.data, 'cdp-token'), 'utf8').trim();
  const version = await (await fetch(`http://127.0.0.1:${r.cdp.port}/json/version`, { headers: { 'X-Roar-Token': token } })).json();
  browserWs = new WebSocket(version.webSocketDebuggerUrl, { headers: { 'X-Roar-Token': token } });
  await new Promise((ok, no) => { browserWs.onopen = ok; browserWs.onerror = no; });
  let n = 0;
  const waiting = new Map();
  browserWs.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
  const bs = (method, params = {}, sessionId) => new Promise((ok) => { const id = ++n; waiting.set(id, ok); browserWs.send(JSON.stringify({ id, method, params, sessionId })); });
  const agent = (await bs('Target.createTarget', { url: site + '/agent' })).result?.targetId;
  check(!!agent, 'an agent opened a background tab');
  const session = (await bs('Target.attachToTarget', { targetId: agent, flatten: true })).result?.sessionId;
  await sleep(800);
  await bs('Page.bringToFront', {}, session);
  await bs('Target.activateTarget', { targetId: agent });
  await sleep(800);
  check(await shownUrl() === site + '/a', `Roar still shows the person's tab (${await shownUrl()})`);
  const w = await who();
  check(allAre(w, site + '/a'), `the agent's brought-to-front tab is not the current window (${JSON.stringify(w)})`);

  reports.length = 0;
  await press(page('/a'), 'L');
  const inPage = await until(async () => commands()[0], 5000);
  check(inPage?.command === 'autofill_login' && inPage.tab === site + '/a' && inPage.current === site + '/a',
    `⇧⌘L in the page: the extension fills the tab in front (${JSON.stringify(inPage)})`);

  reports.length = 0;
  await press('sidebar', 'L');
  const fromSidebar = await until(async () => commands()[0], 5000);
  check(fromSidebar?.command === 'autofill_login' && fromSidebar.current === site + '/a',
    `⇧⌘L while the sidebar has the keyboard reaches the shown tab (${JSON.stringify(fromSidebar)})`);
  reports.length = 0;
  await press('sidebar', 'U');
  await sleep(1500);
  check(commands().length === 0, `a key no extension uses stays with the sidebar (${JSON.stringify(commands())})`);

  // Frames.
  await open('/frames');
  await sleep(2500);
  const fr = await r.cdp.evaluate(W, `(async () => {
    const t = (await chrome.tabs.query({})).find((x) => x.url.endsWith('/frames'));
    const nav = await chrome.webNavigation.getAllFrames({ tabId: t.id });
    const ex = await chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, func: () => location.href });
    return { nav: nav.length, cs: frames_.filter((f) => f.tab === t.id).map((f) => f.url), ex: ex.map((e) => e.result) };
  })()`);
  const has = (list, part) => (list || []).some((u) => u.includes(part));
  check(fr?.nav === 6, `webNavigation lists every frame (${fr?.nav})`);
  check(has(fr?.cs, 'localhost:') && has(fr?.cs, '127.0.0.1:') && has(fr?.cs, '/inner?late'),
    `content scripts run in cross-origin, same-origin and late iframes (${JSON.stringify(fr?.cs)})`);
  check(has(fr?.ex, 'about:srcdoc') && has(fr?.ex, 'about:blank') && fr?.ex.length === 6,
    `executeScript({allFrames}) reaches every frame, about:blank and srcdoc too (${JSON.stringify(fr?.ex)})`);

  // The inline menu.
  await open('/menu');
  const menu = await until(async () => (await r.cdp.evaluate(W, 'menus'))?.find((m) => m.acked), 8000);
  check(menu?.tab === site + '/menu' && menu.frameId > 0 && menu.url?.startsWith(`chrome-extension://${extId}/menu.html`),
    `an inline menu iframe connects to the worker from its tab (${JSON.stringify(menu)})`);
  check(!!(await until(async () => allAre(await who(), site + '/menu'))), 'the menu page is the current window');

  // A worker that starts again gets the shim again: Chromium stops idle workers, here DevTools stops them all. The
  // worker keeps its target (and Roar's session), so a mark left in the old one tells them apart.
  await r.cdp.evaluate(W, 'globalThis.oldWorker = true');
  const pageSession = (await bs('Target.attachToTarget', { targetId: (await r.cdp.find(page('/menu'))).id, flatten: true })).result?.sessionId;
  await bs('ServiceWorker.enable', {}, pageSession);
  await bs('ServiceWorker.stopAllWorkers', {}, pageSession);
  await sleep(1000);
  await open('/b2');  // Its content script wakes the worker.
  check(!!(await until(async () => (await r.cdp.evaluate(W, 'globalThis.oldWorker === undefined && frames_.length > 0')) === true, 15000)),
    'the probe worker started again');
  check(!!(await until(async () => allAre(await who(), site + '/b2'), 15000)), `the restarted worker answers with the shown tab (${JSON.stringify(await who().catch(() => null))})`);
} catch (e) {
  check(false, String(e.stack || e));
} finally {
  try { browserWs?.close(); } catch {}
  await r.stop();
  web.close();
  rmSync(ext, { recursive: true, force: true });
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
