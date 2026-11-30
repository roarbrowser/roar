// Picture in picture on any page with a video (pip_runner.h) and the two-step full screen (Controller::FullScreenStep).
// PiP: a plain page, a site that sets disablePictureInPicture, replaces requestPictureInPicture in its own world and
// closes the window from its enterpictureinpicture handler, a player in a cross-origin iframe (its own process),
// a page whose Permissions-Policy forbids it (the tab floats instead), a canvas (a screen viewer: it plays through a
// hidden video), and a page with neither. Each is started with the ⇧⌘P command and checked from the page's own
// document, then stopped the same way. Screen sharing: a page's getDisplayMedia gets the picker, not a refusal.
// Full screen: run fullScreen three times; state.fullScreen goes 0 → 1 (sidebar hidden) → 2 (native) → 0, and
// the sidebar comes back. Headless windows can't go native full screen, so headless runs skip those steps; WINDOWED=1
// runs a windowed scratch Roar for them (over SSH: through gui-run). macOS refuses full screen while the screen is
// locked (a plain AppKit window too), so those steps only pass on an unlocked screen.
// Scratch Roar with its own data dir.
// Usage: node tests/pip_fullscreen_test.mjs <Roar binary>   (WINDOWED=1 for native full screen)
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-pip-')));
cdpAuth(data);
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const port = await freePort();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// A playing video without any codec: a canvas stream.
const video = (attrs = '') => `<video ${attrs} muted playsinline style="width:480px;height:270px"></video><script>
  const c = document.createElement('canvas'); c.width = 320; c.height = 180; const g = c.getContext('2d'); let n = 0;
  setInterval(() => { g.fillStyle = 'hsl(' + (n++ * 7 % 360) + ' 70% 50%)'; g.fillRect(0, 0, 320, 180); }, 50);
  const v = document.querySelector('video'); v.srcObject = c.captureStream(20); v.play();
</script>`;
const hostile = `<script>
  // What sites that don't want picture in picture do.
  HTMLVideoElement.prototype.requestPictureInPicture = () => Promise.reject(new DOMException('nope', 'NotAllowedError'));
  addEventListener('DOMContentLoaded', () => document.querySelector('video').addEventListener('enterpictureinpicture', () => document.exitPictureInPicture()));
</script>`;
let other = '';  // The cross-origin server, for the embed.
const pages = {
  '/plain': () => video(),
  '/disabled': () => hostile + video('disablepictureinpicture'),
  '/embed': () => `<p>embed</p><iframe src="${other}/frame" width="520" height="320" allow="autoplay"></iframe>`,
  '/policy': () => video(),
  // A remote screen viewer draws on a canvas (noVNC); nothing changes while the screen stands still, so the first
  // frame only comes from Roar's requestFrame.
  '/canvas': () => `<canvas width="640" height="360" style="width:640px;height:360px"></canvas><script>
    const g = document.querySelector('canvas').getContext('2d'); g.fillStyle = '#2a6'; g.fillRect(0, 0, 640, 360);
  </script>`,
  // A sparkline-sized canvas doesn't count.
  '/none': () => '<p>no video here</p><canvas width="120" height="40"></canvas>',
  '/share': () => '<p>screen sharing</p>',
};
const web = createServer((q, r) => {
  const page = pages[q.url];
  if (!page) return r.writeHead(404).end();
  if (q.url === '/policy') r.setHeader('permissions-policy', 'picture-in-picture=()');
  r.setHeader('content-type', 'text/html');
  r.end(`<!doctype html><title>${q.url.slice(1)}</title>${page()}`);
}).listen(0, '127.0.0.1');
// localhost is another site than 127.0.0.1, so its frame gets its own process (an out-of-process iframe).
const embedded = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(`<!doctype html><title>frame</title>${video()}`); }).listen(0, '127.0.0.1');
await Promise.all([web, embedded].map((s) => new Promise((r) => s.once('listening', r))));
const site = `http://127.0.0.1:${web.address().port}`;
other = `http://localhost:${embedded.address().port}`;

const windowed = process.env.WINDOWED === '1';
const roar = spawn(bin, windowed ? ['--noerrdialogs'] : ['--headless=new', '--noerrdialogs'], {
  env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_VIEW_TEST: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const results = [];
const fsLog = [], menus = [];
roar.stderr.on('data', (b) => {
  for (const m of String(b).matchAll(/^pip: (.*)$/gm)) results.push(m[1]);
  for (const m of String(b).matchAll(/^fullscreen: (.*)$/gm)) fsLog.push(m[1]);
  for (const m of String(b).matchAll(/^menu: (.*)$/gm)) menus.push(m[1].split('|'));
});
const cleanup = () => { try { roar.kill('SIGKILL'); } catch {} web.close(); embedded.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

async function evaluate(target, expr) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id === 1) ok(d); }; ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
}
const find = async (pred) => { for (let i = 0; i < 40; i++) { const t = (await list()).find(pred); if (t) return t; await sleep(250); } return null; };
let sidebar;
const run = (id) => evaluate(sidebar, `ask({cmd:'run',id:${JSON.stringify(id)}})`);
const state = () => evaluate(sidebar, `ask({cmd:'state'})`);
// The next "pip: …" line Roar writes.
const nextResult = async () => { const n = results.length; for (let i = 0; i < 40 && results.length === n; i++) await sleep(100); return results[n] ?? '(none)'; };
const inPip = (t) => evaluate(t, `!!document.pictureInPictureElement`);

try {
  for (let i = 0; i < 60 && !sidebar; i++) { try { sidebar = (await list()).find((x) => x.url.includes('sidebar.html')); } catch {} if (!sidebar) await sleep(500); }
  if (!sidebar) throw new Error('Roar did not start');
  await sleep(2500);
  // One full screen item, Roar's (View > Enter Full Screen, 🌐F caught by its key monitor): no AppKit item calling
  // toggleFullScreen:, and no bare key equivalent that plain typing could hit.
  check(menus.length === 1 && menus[0][0] === 'View' && menus[0][1].startsWith('Enter Full Screen') && menus[0][2] === '' && menus[0][3] === 'run:',
    `menu: one Enter Full Screen item, Roar's own, in View (${JSON.stringify(menus)})`);
  // Roar posted a plain F and then fn+F to itself (ROAR_VIEW_TEST): only the second is 🌐F.
  const taken = fsLog.filter((l) => l === 'key fn+F').length;
  check(taken === 1 && (await state()).fullScreen === 1, `🌐F: the key monitor takes fn+F and lets a plain F through (${taken} taken)`);
  await run('sidebar');

  for (const [path, frameUrl] of [['/plain'], ['/disabled'], ['/embed', `${other}/frame`]]) {
    await run(`open:${site}${path}`);
    const page = await find((t) => t.url === site + path && t.type === 'page');
    const doc = frameUrl ? await find((t) => t.url === frameUrl) : page;
    if (!doc) { check(false, `${path}: page${frameUrl ? ' and its frame' : ''} listed`); continue; }
    if (frameUrl) check(doc.type === 'iframe', `${path}: the player is an out-of-process iframe (${doc.type})`);
    for (let i = 0; i < 20 && !(await evaluate(doc, `document.querySelector('video')?.readyState > 0`)); i++) await sleep(250);
    await run('pip');
    const r = await nextResult();
    await sleep(500);
    check(r === 'enter' && await inPip(doc), `${path}: ⇧⌘P enters picture in picture (${r})`);
    if (path === '/disabled') check(await evaluate(doc, `!document.querySelector('video').disablePictureInPicture`), `${path}: disablePictureInPicture was cleared`);
    await run('pip');
    const out = await nextResult();
    await sleep(300);
    check(out === 'exit' && !(await inPip(doc)), `${path}: ⇧⌘P again leaves it (${out})`);
  }

  // The tab menu's Picture in picture acts on its own tab, even when another is in front.
  {
    const plain = (await state()).tabs.find((t) => t.url === site + '/plain');
    const doc = await find((t) => t.url === site + '/plain' && t.type === 'page');
    await evaluate(sidebar, `ask({cmd:'tab.pip',id:${plain.id}})`);
    const r = await nextResult();
    await sleep(500);
    check(r === 'enter' && await inPip(doc), `tab menu: Picture in picture on a background tab (${r})`);
    await evaluate(sidebar, `ask({cmd:'tab.pip',id:${plain.id}})`);
    await nextResult();
  }

  await run(`open:${site}/policy`);
  await find((t) => t.url === site + '/policy');
  await sleep(1500);
  await run('pip');
  const blocked = await nextResult();
  await sleep(800);
  const floated = (await state()).tabs.find((t) => t.url === site + '/policy');
  check(blocked === 'blocked' && floated?.floating, `/policy: forbidden by Permissions-Policy, so the tab floats (${blocked}, floating=${floated?.floating})`);

  // A canvas plays through a hidden video Roar adds, which goes away again on leaving.
  {
    await run(`open:${site}/canvas`);
    const doc = await find((t) => t.url === site + '/canvas' && t.type === 'page');
    await sleep(800);
    await run('pip');
    const r = await nextResult();
    await sleep(500);
    const shown = await evaluate(doc, `JSON.stringify({ pip: document.pictureInPictureElement?.tagName, live: !!document.pictureInPictureElement?.srcObject?.active, w: document.pictureInPictureElement?.videoWidth, px: [...document.querySelector('canvas').getContext('2d').getImageData(10, 10, 1, 1).data].join() })`);
    check(r === 'enter' && shown?.pip === 'VIDEO' && shown.live && shown.w === 640 && shown.px === '34,170,102,255', `/canvas: ⇧⌘P shows the canvas in picture in picture (${r}, ${JSON.stringify(shown)})`);
    await run('pip');
    const out = await nextResult();
    await sleep(300);
    const left = await evaluate(doc, `JSON.stringify({ pip: !!document.pictureInPictureElement, videos: document.querySelectorAll('video').length })`);
    check(out === 'exit' && left && !left.pip && left.videos === 0, `/canvas: ⇧⌘P again leaves it and removes the hidden video (${out}, ${JSON.stringify(left)})`);
  }

  await run(`open:${site}/none`);
  await find((t) => t.url === site + '/none');
  await sleep(800);
  await run('pip');
  check(await nextResult() === 'none', '/none: no video (and only a tiny canvas) says so');


  // Full screen in two steps.
  const s0 = await state();
  check(s0.fullScreen === 0, `full screen: starts at step 0 (${s0.fullScreen})`);
  await run('fullScreen');
  await sleep(600);
  const s1 = await state();
  check(s1.fullScreen === 1, `full screen: first press hides the sidebar (step ${s1.fullScreen})`);
  if (windowed) {
    await run('fullScreen');
    let s2; for (let i = 0; i < 30; i++) { await sleep(200); s2 = await state(); if (s2.fullScreen === 2) break; }
    check(s2.fullScreen === 2, `full screen: second press goes native full screen (step ${s2.fullScreen})`);
    const tab = await find((t) => t.url === site + '/none' && t.type === 'page');
    const fill = await evaluate(tab, `({ w: innerWidth, h: innerHeight, sw: screen.width, sh: screen.height })`);
    check(fill && fill.w === fill.sw && fill.h === fill.sh, `full screen: the page fills the screen edge to edge (${JSON.stringify(fill)})`);
    await run('fullScreen');
    let s3; for (let i = 0; i < 30; i++) { await sleep(200); s3 = await state(); if (s3.fullScreen === 0) break; }
    check(s3.fullScreen === 0, `full screen: third press leaves full screen and brings the sidebar back (step ${s3.fullScreen})`);
  } else {
    await run('sidebar');
  }
  // ⌃⌘F, the older full screen key, typed in a page.
  {
    if ((await state()).fullScreen !== 0) await run('sidebar');
    const tab = await find((t) => t.url === site + '/none' && t.type === 'page');
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const send = (method, params) => new Promise((ok) => { const n = ++id; ws.addEventListener('message', function on(e) { if (JSON.parse(e.data).id === n) { ws.removeEventListener('message', on); ok(); } }); ws.send(JSON.stringify({ id: n, method, params })); });
    for (const type of ['rawKeyDown', 'keyUp'])
      await send('Input.dispatchKeyEvent', { type, modifiers: 2 | 4, windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 3, key: 'f', code: 'KeyF' });
    ws.close();
    await sleep(500);
    check((await state()).fullScreen === 1, '⌃⌘F in a page takes the first step');
    await run('sidebar');
    await sleep(300);
  }
  // Showing the sidebar by hand after step one is a fresh start, not step two.
  if ((await state()).fullScreen === 1) await run('sidebar');
  await run('fullScreen');
  await sleep(300);
  await run('sidebar');
  await sleep(300);
  check((await state()).fullScreen === 0, 'full screen: ⌥⌘B after the first press goes back to step 0');

  // Screen sharing: a page's getDisplayMedia gets Chromium's own picker (a window of its own on Mac), not a refusal.
  {
    await run(`open:${site}/share`);
    const doc = await find((t) => t.url === site + '/share' && t.type === 'page');
    await sleep(500);
    const ws = new WebSocket(doc.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    const r = await new Promise((ok) => {
      ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id === 1) ok(d.result?.result?.value); };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { userGesture: true, awaitPromise: true, returnByValue: true, expression:
        `Promise.race([navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => 'stream', (e) => 'refused: ' + e.name), new Promise((r) => setTimeout(() => r('picker'), 2500))])` } }));
    });
    ws.close();
    check(r === 'picker', `/share: getDisplayMedia opens the picker (${r})`);
  }
} catch (e) {
  check(false, String(e?.stack || e));
} finally {
  cleanup();
}
if (failed && fsLog.length) console.log('full screen log:\n  ' + fsLog.join('\n  '));
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
