// Automatic picture in picture (Controller::AutoPipLeave/AutoPipReturn, pip_runner.h kAutoEnter/kAutoExit), against a
// headless scratch Roar (needs a build and ffmpeg for a short VP8 + Opus clip with a real audio track).
// The person switches tabs through the sidebar's tab.activate (the same path as a click, ⌃Tab and ⌘1-9):
//   1. a video playing with sound + switch away → it goes into picture in picture
//   2. switch back → that picture in picture closes
//   3. a muted video → nothing          4. a paused video → nothing
//   5. Settings' autoPip off → nothing  6. an agent's createTarget / activateTarget / bringToFront → nothing
//   7. picture in picture the person opened by hand stays when they come back
//   8. the person closed the auto window while away → coming back does nothing
// Usage: node tests/auto_pip_test.mjs <Roar binary>
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-autopip-')));
const media = realpathSync(mkdtempSync(join(tmpdir(), 'roar-autopip-media-')));
cdpAuth(data);
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const port = await freePort();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// 30 s of test pattern with a 440 Hz tone: VP8 + Opus, which every build decodes.
const clipPath = join(media, 'clip.webm');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '30', '-c:v', 'libvpx', '-b:v', '150k',
  '-c:a', 'libopus', '-shortest', clipPath]);
const clip = readFileSync(clipPath);

const player = (attrs) => `<video src="/clip.webm" ${attrs} loop playsinline style="width:480px;height:270px"></video>`;
const pages = {
  '/audible': () => player('') + '<video src="/clip.webm" loop playsinline style="width:80px;height:45px"></video>',
  '/muted': () => player('muted autoplay'),
  '/paused': () => player('preload="auto"'),
  '/other': () => '<p>another tab</p>',
};
const web = createServer((q, r) => {
  if (q.url === '/clip.webm') return r.writeHead(200, { 'content-type': 'video/webm', 'content-length': clip.length }).end(clip);
  const page = pages[q.url];
  if (!page) return r.writeHead(404).end();
  r.setHeader('content-type', 'text/html');
  r.end(`<!doctype html><title>${q.url.slice(1)}</title>${page()}`);
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], {
  env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_VIEW_TEST: '1' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
const auto = [];
roar.stderr.on('data', (b) => { for (const m of String(b).matchAll(/^autopip: (.*)$/gm)) auto.push(m[1]); });
const cleanup = () => {
  try { roar.kill('SIGKILL'); } catch {}
  web.close();
  for (const d of [data, media]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

async function evaluate(target, expr, gesture = false) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => {
    ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id === 1) ok(d); };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true, userGesture: gesture } }));
  });
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
}
const find = async (pred) => { for (let i = 0; i < 40; i++) { const t = (await list()).find(pred); if (t) return t; await sleep(250); } return null; };
let sidebar;
const ask = (m) => evaluate(sidebar, `ask(${JSON.stringify(m)})`);
const state = () => ask({ cmd: 'state' });
const tabOf = async (path) => (await state()).tabs.find((t) => t.url === site + path);
// The person clicks a tab in the sidebar.
const show = async (path) => { await ask({ cmd: 'tab.activate', id: (await tabOf(path)).id }); };
const inPip = (doc) => evaluate(doc, `!!document.pictureInPictureElement`);
// The next "autopip: …" line, or '(none)' when Roar did nothing within |ms|.
const nextAuto = async (ms = 3000) => { const n = auto.length; for (let i = 0; i < ms / 100 && auto.length === n; i++) await sleep(100); return auto[n] ?? '(none)'; };
const quiet = async (ms = 2500) => { const n = auto.length; await sleep(ms); return auto.slice(n); };
const waitAudible = async (path, want) => { for (let i = 0; i < 40; i++) { if (!!(await tabOf(path))?.audible === want) return true; await sleep(150); } return false; };

try {
  for (let i = 0; i < 60 && !sidebar; i++) { try { sidebar = (await list()).find((x) => x.url.includes('sidebar.html')); } catch {} if (!sidebar) await sleep(500); }
  if (!sidebar) throw new Error('Roar did not start');
  for (let i = 0; i < 40 && !(await evaluate(sidebar, `typeof ask === 'function'`)); i++) await sleep(250);
  await sleep(1500);
  check((await ask({ cmd: 'state' })).settings?.autoPip === true, 'settings: autoPip is on by default');

  const docs = {};
  for (const path of ['/other', '/muted', '/paused', '/audible']) {
    await ask({ cmd: 'run', id: `open:${site}${path}` });
    docs[path] = await find((t) => t.url === site + path && t.type === 'page');
    if (!docs[path]) throw new Error(`${path} not listed`);
  }
  for (const path of ['/muted', '/paused', '/audible'])
    for (let i = 0; i < 40 && !(await evaluate(docs[path], `document.querySelector('video').readyState > 2`)); i++) await sleep(250);
  const audible = docs['/audible'];
  const play = async () => {
    await show('/audible');
    await evaluate(audible, `Promise.all([...document.querySelectorAll('video')].map((v) => v.play())).then(() => 'playing', (e) => e.name)`, true);
    return waitAudible('/audible', true);
  };

  // 1 + 2.
  check(await play(), '/audible: plays with sound (MediaWatcher marks the tab audible)');
  await show('/other');
  const r1 = await nextAuto();
  await sleep(400);
  const big = await evaluate(audible, `document.pictureInPictureElement === document.querySelector('video')`);
  check(r1 === 'enter' && await inPip(audible) && big, `switch away: the larger playing video goes into picture in picture (${r1}, largest=${big})`);
  await show('/audible');
  const r2 = await nextAuto();
  await sleep(400);
  check(r2 === 'exit' && !(await inPip(audible)), `switch back: Roar's picture in picture closes (${r2})`);

  // 3. Muted (autoplaying) video.
  await show('/muted');
  await evaluate(docs['/muted'], `document.querySelector('video').play().then(() => 'ok', (e) => e.name)`, true);
  await sleep(1200);
  await show('/other');
  const r3 = await quiet();
  check(r3.length === 0 && !(await inPip(docs['/muted'])), `muted video: switching away does nothing (${JSON.stringify(r3)})`);

  // 4. Paused video (loaded, never played) and a paused one that played before.
  await show('/paused');
  await sleep(500);
  await show('/other');
  const r4 = await quiet();
  check(r4.length === 0 && !(await inPip(docs['/paused'])), `paused video: switching away does nothing (${JSON.stringify(r4)})`);
  await play();
  await evaluate(audible, `document.querySelectorAll('video').forEach((v) => v.pause())`);
  await waitAudible('/audible', false);
  await show('/other');
  const r4b = await quiet();
  check(r4b.length === 0 && !(await inPip(audible)), `paused after playing: switching away does nothing (${JSON.stringify(r4b)})`);

  // 5. Setting off.
  await ask({ cmd: 'settings.set', settings: { autoPip: false } });
  await play();
  await show('/other');
  const r5 = await quiet();
  check(r5.length === 0 && !(await inPip(audible)), `setting off: switching away does nothing (${JSON.stringify(r5)})`);
  await ask({ cmd: 'settings.set', settings: { autoPip: true } });

  // 6. An agent opens and activates other tabs while the video plays in front.
  {
    await play();
    const front = async () => (await state()).tabs.find((t) => t.active)?.url.replace(site, '');
    const shown = await front();
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const send = (method, params = {}, sessionId) => new Promise((ok) => {
      const n = ++id;
      ws.addEventListener('message', function on(e) { const d = JSON.parse(e.data); if (d.id === n) { ws.removeEventListener('message', on); ok(d); } });
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const made = await send('Target.createTarget', { url: `${site}/other?agent` });
    const other = docs['/other'];
    await send('Target.activateTarget', { targetId: other.id });
    const att = await send('Target.attachToTarget', { targetId: other.id, flatten: true });
    if (att.result?.sessionId) await send('Page.bringToFront', {}, att.result.sessionId);
    if (made.result?.targetId) await send('Target.activateTarget', { targetId: made.result.targetId });
    const r6 = await quiet(3000);
    ws.close();
    const after = await front();
    check(!!made.result?.targetId && r6.length === 0 && !(await inPip(audible)),
      `agent createTarget/activateTarget/bringToFront: no picture in picture (${JSON.stringify(r6)}, shown ${shown} → ${after})`);
  }

  // 7. Picture in picture the person opened stays when they come back.
  {
    await play();
    await ask({ cmd: 'run', id: 'pip' });
    // The manual window opens asynchronously: poll for it instead of one fixed wait, and give Roar's
    // "already" line a longer leash too. Under the weekly suite's load (a build just finished, the
    // machine busy) both can pass the old 800 ms and 3 s windows; the 2026-12-17 run caught it.
    let manual = false;
    for (let i = 0; i < 16 && !manual; i++) { manual = await inPip(audible); if (!manual) await sleep(250); }
    await show('/other');
    const away = await nextAuto(8000);
    await show('/audible');
    const back = await quiet(2000);
    check(manual && away === 'already' && back.length === 0 && await inPip(audible),
      `manual picture in picture: left alone when switching away (${away}) and back (${JSON.stringify(back)})`);
    await evaluate(audible, `document.exitPictureInPicture().then(() => 'out')`);
  }

  // 8. The person closed Roar's window while away: coming back does nothing.
  {
    await play();
    await show('/other');
    const r = await nextAuto();
    await sleep(400);
    await evaluate(audible, `document.exitPictureInPicture().then(() => 'out')`);
    await show('/audible');
    const back = await nextAuto();
    await sleep(300);
    check(r === 'enter' && back === 'none' && !(await inPip(audible)) && !(await evaluate(audible, `document.querySelector('video').paused`)),
      `closed by the person: coming back leaves it closed and the video playing (${r}, ${back})`);
  }
} catch (e) {
  check(false, String(e?.stack || e));
} finally {
  cleanup();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
