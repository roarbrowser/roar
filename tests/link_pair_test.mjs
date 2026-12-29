// Two links side by side (src/link_pair.h): ⌥⌘-click marks a first link and opens it beside the second; Esc, the same
// link again or leaving the page clears the mark; the right-click items; iframes, shadow DOM, pictures in links; what a
// page can't do; ghost tabs and spaces. Headless scratch Roar; ROAR_MENU_TEST holds the native menu so its items can be read.
// Usage: node tests/link_pair_test.mjs <Roar binary> [shots dir]
import { createServer } from 'node:http';
import { join } from 'node:path';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2], shots = process.argv[3];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const at = (x, y) => `position:absolute;left:${x}px;top:${y}px`;
const pic = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#58a"/></svg>`;
const list = `<style>body{font:20px system-ui}a,p,iframe{position:absolute;left:30px;margin:0}</style>
  <a style="top:40px" href="/a">First <b>story</b></a><a style="top:90px" href="/b">Second story</a>
  <a style="top:140px" href="/a">First story, again</a>
  <a style="top:190px" href="javascript:document.title='ran'">Script</a><a style="top:240px" href="file:///etc/hosts">File</a>
  <a style="top:290px" href="/pic">${pic}</a>
  <p style="top:380px" id="two">See <a style="position:static" href="/a">First story</a> and <a style="position:static" href="/b">Second story</a> today</p>
  <p style="top:430px" id="three">See <a style="position:static" href="/a">one</a> <a style="position:static" href="/b">two</a> <a style="position:static" href="/c">three</a></p>`;
const cookies = {};
const web = createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  cookies[p] = req.headers.cookie || '';
  const h = { 'content-type': 'text/html; charset=utf-8' };
  const port = web.address().port;
  let body = `<title>${p.slice(1)}</title><h1>${p}</h1>`;
  if (p.startsWith('/list')) body = `<title>list</title>${list}`;
  if (p === '/csp') h['content-security-policy'] = "default-src 'none'; style-src 'none'; script-src 'none'", body = `<a style="${at(0, 0)}" href="/a">First story</a><br><br><a href="/b">Second story</a>`;
  if (p === '/login') h['set-cookie'] = 'who=space2; Path=/', body = `<title>login</title>${list}`;
  if (p === '/frames') body = `<style>iframe{position:absolute;left:0;width:500px;height:150px;border:0}</style>
    <iframe style="top:0" src="http://localhost:${port}/inner"></iframe><iframe style="top:200px" src="/inner2"></iframe>
    <iframe style="top:400px" id="made"></iframe><script>const d = made.contentDocument; d.open(); d.write('<body style="margin:0"><a style="position:absolute;left:30px;top:40px;font-size:20px" href="/made">Written link</a>'); d.close();</script>`;
  if (p === '/inner') body = `<a style="${at(30, 40)}" href="/fa">Framed first</a>`;
  if (p === '/inner2') body = `<a style="${at(30, 40)}" href="/fb">Framed second</a>`;
  if (p === '/shadow') body = `<x-l style="${at(30, 40)}"></x-l><a style="${at(30, 90)}" href="/b">Second story</a><script>
    customElements.define('x-l', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<a href="/sh"><span>In a shadow</span></a>'; } });</script>`;
  if (p === '/hostile') body = `<script>
    for (const k of ['altKey', 'metaKey']) Object.defineProperty(MouseEvent.prototype, k, { get: () => true });
    for (const t of ['mousedown', 'click']) window.addEventListener(t, () => { window.seen = (window.seen || 0) + 1; }, true);
    window.fake = () => { for (const a of document.links) { a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, altKey: true, metaKey: true })); } };
    document.addEventListener('click', (e) => { if (!e.isTrusted) e.preventDefault(); });
    </script><a style="${at(30, 40)}" href="#one">One</a><a style="${at(30, 90)}" href="/b">Two</a>`;
  if (p === '/names') body = `<a style="${at(30, 40)}" href="/a">Q&amp;A \u202Egnp.exe with a very long title that goes on and on</a><a style="${at(30, 90)}" href="/b">Second</a>`;
  if (p === '/spa') body = `<title>spa</title>${list}`;
  res.writeHead(200, h).end(body);
}).listen(0);
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const r = await launch({ bin, env: { ROAR_MENU_TEST: '1' } });
const ask = (m) => r.cdp.sidebar(`ask(${JSON.stringify(m)})`);
const state = () => ask({ cmd: 'state' });
const pathOf = (t) => t.url.replace(site, '').replace(/^http:\/\/localhost:\d+/, '');
const shown = (st) => { const a = st.tabs.find((t) => t.active); return a?.split ? [a, st.tabs.find((t) => t.id === a.splitWith)].sort((x, y) => y.splitFirst - x.splitFirst) : [a]; };
const names = (st) => shown(st).filter(Boolean).map(pathOf).join(' | ');
const MOD = 5;  // ⌥⌘
let page = '', ghostId = 0;
const send = (method, params) => (ghostId ? ask({ cmd: 'test.input', id: ghostId, method, params }) : r.cdp.send(page, method, params));
const mouse = async (x, y, { button = 'left', modifiers = 0 } = {}) => {
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mousePressed' ? (button === 'left' ? 1 : 2) : 0, clickCount: 1, modifiers });
  await sleep(350);
};
const pick = (x, y) => mouse(x, y, { modifiers: MOD });
const esc = async () => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 53 }); await sleep(350); };
const marked = () => r.cdp.evaluate(page, `document.querySelectorAll('roar-link-mark').length`);
const open = async (path) => { page = site + path; await ask({ cmd: 'run', id: `open:${page}` }); await until(() => r.cdp.find((t) => t.url === page)); await sleep(700); };
const settle = () => sleep(1200);
const count = async () => (await state()).tabs.length;
const menu = async (x, y) => { await mouse(x, y, { button: 'right' }); return until(async () => { const m = await ask({ cmd: 'test.menu' }); return m.items.length && m.items; }, 4000); };
const choose = async (label) => { const p = (await ask({ cmd: 'test.menu', pick: label })).picked; await sleep(400); return p; };
const shot = async (target, file) => { if (shots) await r.cdp.screenshot(target, join(shots, file)); };
const sideItems = (items) => (items || []).filter((l) => /Side by Side/.test(l));

try {
  await r.cdp.waitFor();
  await sleep(2500);

  // A page without a script of its own: the first press is the first thing that ever runs there.
  await open('/list1');
  let before = await state(), origin = before.tabs.find((t) => t.active);
  await pick(60, 52);
  check((await marked()) === 1 && (await count()) === before.tabs.length, '⌥⌘-click marks the first link and opens nothing');
  await shot(page, '1-first-link-marked.png');
  await pick(60, 102);
  await settle();
  let st = await state();
  check(names(st) === '/a | /b', `the second one opens both, first left (${names(st)})`);
  check(st.tabs.length === before.tabs.length + 2, `as two new tabs (${before.tabs.length} -> ${st.tabs.length})`);
  check(shown(st)[0].active, 'the left one has the focus');
  check((await marked()) === 0 && st.tabs.some((t) => t.id === origin.id && t.url === page), 'the page stays open, unmarked');
  const widths = [];
  for (const p of ['/a', '/b']) widths.push(await r.cdp.evaluate((t) => t.url === site + p, 'innerWidth'));
  check(widths[0] > 100 && Math.abs(widths[0] - widths[1]) < 4, `two equal panes (${widths})`);
  await shot((t) => t.url === site + '/a', '2-pair-left.png');
  await shot((t) => t.url === site + '/b', '2-pair-right.png');
  await shot('sidebar', '2-pair-sidebar.png');
  const order = st.tabs.filter((t) => !t.pinned).map(pathOf);
  check(order.indexOf('/a') === order.indexOf('/list1') + 1, `they come right after the page (${order})`);

  page = site + '/a';
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 48, modifiers: 2 });
  await settle();
  check(names(await state()) === '/list1', `⌃Tab goes back to the page (${names(await state())})`);

  await open('/list2');
  before = await count();
  await pick(60, 52); await esc();
  check((await marked()) === 0, 'Esc clears the mark');
  await pick(60, 102);
  check((await marked()) === 1 && (await count()) === before, 'after Esc the next link is a first one again');
  await pick(60, 102);
  check((await marked()) === 0 && (await count()) === before, 'the marked link again clears it');
  await pick(60, 52); await pick(60, 152);
  check((await marked()) === 0 && (await count()) === before, 'another link to the same address clears it too');
  await pick(50, 202); await pick(50, 252);
  check((await marked()) === 0 && (await count()) === before, 'javascript: and file: links are refused as the first');
  check((await r.cdp.evaluate(page, 'document.title')) === 'list', 'the javascript: link did not run');
  await pick(60, 102); await pick(50, 202); await pick(50, 252);
  check((await marked()) === 1 && (await count()) === before, 'and as the second, keeping the mark');
  await pick(80, 320); await settle();
  check(names(await state()) === '/b | /pic', `a picture inside a link (${names(await state())})`);

  await open('/list3');
  await pick(60, 52);
  await r.cdp.evaluate(page, `history.pushState({}, '', '/list3?x=1')`); await sleep(400);
  page = site + '/list3?x=1';
  check((await marked()) === 1, 'a changed query keeps the mark');
  await r.cdp.evaluate(page, `history.pushState({}, '', '/elsewhere')`); page = site + '/elsewhere'; await sleep(500);
  check((await marked()) === 0, 'a single-page app moving on clears it');
  await pick(60, 52);
  await r.cdp.evaluate(page, `document.links[0].remove()`); await sleep(700);
  before = await count();
  await pick(60, 102);
  check((await marked()) === 1 && (await count()) === before, 'a marked link that left the page is forgotten');
  await r.cdp.evaluate(page, `void (location.href = '/list4')`); page = site + '/list4'; await sleep(1500);
  await pick(60, 52);
  check((await marked()) === 1 && (await count()) === before, 'so is one on a page the person left');
  await r.cdp.evaluate(page, 'history.back()'); page = site + '/elsewhere'; await sleep(1500);
  check((await marked()) === 0, 'and Back brings no old badge');

  await open('/frames');
  await pick(60, 52); await pick(60, 252); await settle();
  check(names(await state()) === '/fa | /fb', `links in two frames, one of another site (${names(await state())})`);
  await open('/frames?2');
  await pick(60, 452); await pick(60, 252); await settle();
  check(names(await state()) === '/made | /fb', `a link in a frame a script wrote (${names(await state())})`);
  await open('/shadow');
  await pick(60, 52); await shot(page, 'shadow-marked.png'); await pick(60, 102); await settle();
  check(names(await state()) === '/sh | /b', `a link in a shadow root (${names(await state())})`);
  await open('/csp');
  await pick(20, 10);
  check((await marked()) === 1, 'the badge shows under a strict content policy');
  await esc();

  await open('/hostile');
  before = await count();
  await r.cdp.evaluate(page, 'fake()'); await sleep(500);
  check((await marked()) === 0 && (await count()) === before, 'clicks a page makes up mark nothing');
  await mouse(45, 52);
  check((await marked()) === 0, 'nor does a plain click where the page fakes the modifier keys');
  page = site + '/hostile#one';
  await r.cdp.evaluate(page, 'window.seen = 0');
  await pick(45, 52);
  check((await marked()) === 1 && (await r.cdp.evaluate(page, 'window.seen')) === 0, 'a real one works there, and the page never sees it');

  // Right-click.
  await open('/list5');
  let items = await menu(60, 52);
  console.log('     menu:', JSON.stringify(items));
  check(sideItems(items).join() === 'Open Side by Side with…', `first link's menu (${sideItems(items)})`);
  await choose('Open Side by Side with…');
  check((await marked()) === 1, 'it marks the link');
  items = await menu(60, 52);
  check(sideItems(items).join() === 'Clear Side by Side Mark', `the marked link's menu (${sideItems(items)})`);
  await choose('-');
  items = await menu(60, 102);
  console.log('     menu:', JSON.stringify(items));
  check(sideItems(items).join() === 'Open Side by Side with “First story”', `the second link's menu (${sideItems(items)})`);
  await choose('Open Side by Side with “First story”'); await settle();
  check(names(await state()) === '/a | /b', `opens the pair (${names(await state())})`);
  await open('/list6');
  items = await menu(50, 202);
  check(!sideItems(items).length, `nothing on a javascript: link (${sideItems(items)})`);
  await choose('-');
  const select = (id) => r.cdp.evaluate(page, `getSelection().selectAllChildren(document.getElementById('${id}')), ''`);
  let hits = 0;
  for (let i = 0; i < 10; i++) { await select('two'); hits += sideItems(await menu(40, 392)).join() === 'Open Both Links Side by Side'; await choose('-'); }
  check(hits === 10, `two links in the selection are offered every time (${hits} of 10)`);
  await select('three');
  items = await menu(40, 442);
  check(!sideItems(items).length, `not three (${sideItems(items)})`);
  await choose('-');
  await select('two'); items = await menu(40, 392);
  console.log('     menu:', JSON.stringify(items));
  await choose('Open Both Links Side by Side'); await settle();
  check(names(await state()) === '/a | /b', `opens both (${names(await state())})`);
  await open('/names');
  await pick(60, 52);
  items = sideItems(await menu(60, 102));
  check(items.length === 1 && /“Q&&A gnp\.exe with/.test(items[0]) && items[0].endsWith('…”'), `a page's text is cleaned and cut (${items})`);
  await choose('-');

  // A page already in a split keeps it.
  await open('/list7'); const seven = (await state()).tabs.find((t) => t.active).id;
  await open('/c'); const c = (await state()).tabs.find((t) => t.active).id;
  await ask({ cmd: 'tab.split', id: c, with: seven, stacked: false }); await settle();
  page = site + '/list7';
  await pick(60, 52); await pick(60, 102); await settle();
  check(names(await state()) === '/a | /b', 'from a page in a split: the pair shows');
  await ask({ cmd: 'tab.activate', id: seven }); await settle();
  check(names(await state()) === '/list7 | /c', `and the page's own split is still there (${names(await state())})`);
  await ask({ cmd: 'tab.activate', id: (await state()).tabs.find((t) => pathOf(t) === '/a').id });

  // Another space: same space, same logins.
  await ask({ cmd: 'space.add', name: 'Two' }); await settle();
  await open('/login');
  await pick(60, 52); await pick(60, 102); await settle();
  st = await state();
  check(names(st) === '/a | /b' && /who=space2/.test(cookies['/a']) && /who=space2/.test(cookies['/b']), `the pair stays in its space with its logins (${cookies['/b']})`);

  // Ghost: hidden from CDP, so clicks go through Roar.
  await ask({ cmd: 'run', id: 'newGhostTab' });
  await until(() => r.cdp.evaluate('command.html', `!document.getElementById('ghost').hidden`), 5000); await sleep(400);
  await r.cdp.evaluate('command.html', `ask({cmd:'open', text: ${JSON.stringify(site + '/list8')}, newTab: true})`);
  const ghost = await until(async () => (await state()).tabs.find((t) => t.ghost && pathOf(t) === '/list8' && !t.loading), 15000);
  await sleep(1500);
  ghostId = ghost?.id;
  const ghosts = async () => (await state()).tabs.filter((t) => t.ghost).length;
  await pick(60, 52);
  check((await ghosts()) === 1, 'in a ghost tab the first link only marks');
  await esc(); await pick(60, 102);
  check((await ghosts()) === 1, 'Esc works there');
  await pick(60, 52); await settle();
  st = await state();
  check(names(st) === '/b | /a' && shown(st).every((t) => t.ghost), `a ghost tab's pair is ghost (${names(st)}, ${shown(st).map((t) => t?.ghost)})`);
  check(!cookies['/a'], 'and carries no login of the space');
} catch (e) {
  check(false, String(e.stack || e));
} finally {
  await r.stop();
  web.close();
  web.closeAllConnections();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
