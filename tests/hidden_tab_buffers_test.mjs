// A hidden tab's window gives its GPU back buffers back. Every Roar tab has its own window, and each hidden one kept
// three window-sized buffers in the GPU process for as long as the tab stayed open (1.4 GB with 21 tabs on a Retina
// screen). Six tabs are shown one after the other; only the one in front may hold window-sized buffers afterwards,
// and a tab shown again must draw. Counts the GPU process's IOSurface regions of 4 MB and more (tiles are smaller).
// Then twelve tabs: only the few hidden last may keep their last frame's tiles (IOSurfaces of 1 to 4 MB), and a tab
// whose frame was given back must draw, keep its page and take text once shown again, and give an agent a screenshot.
// Headless scratch Roar, driven over CDP.
// Usage: node tests/hidden_tab_buffers_test.mjs <Roar.app>
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const app = resolve(process.argv[2]);
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-tab-buffers-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const web = createServer((req, res) => {
  const n = req.url.slice(1);
  res.setHeader('content-type', 'text/html');
  res.end(`<title>${n}</title><style>body{margin:0}div{height:300px;background:linear-gradient(red,blue);border-bottom:1px solid #ccc}</style><h1>${n}</h1><input id=i>` + Array.from({ length: 30 }, (_, i) => `<div>${n} row ${i}</div>`).join(''));
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

// No unloading: the tabs keep their pages, so only the buffers can go.
const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs'],
  { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_UNLOAD_HIDDEN_MINUTES: '0' }, stdio: 'ignore' });
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }
const evalOn = async (target, expression) => {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) ok(m); }; ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); });
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
};
const ask = async (payload) => evalOn((await list()).find((x) => x.url.includes('sidebar.html')), `ask(${JSON.stringify(payload)})`);
const target = async (name) => (await list()).find((x) => x.type === 'page' && x.url === `${base}/${name}`);

// The scratch Roar's GPU process's IOSurface regions of 4 MB and more.
function surfaces(min, max) {
  const row = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command=']).toString().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).find((m) => m && +m[2] === roar.pid && /--type=gpu-process/.test(m[3]));
  if (!row) return -1;
  let out = '';
  try { out = execSync(`vmmap -noCoalesce ${row[1]} 2>/dev/null | grep '^IOSurface'`, { maxBuffer: 1 << 26 }).toString(); } catch {}
  let n = 0;
  for (const l of out.split('\n')) { const m = l.match(/\[\s*([0-9.]+)([KMG])/); const mb = m ? +m[1] * (m[2] === 'K' ? 1 / 1024 : m[2] === 'G' ? 1024 : 1) : 0; if (mb >= min && mb < max) n++; }
  return n;
}
const bigSurfaces = () => surfaces(4, Infinity);
const tiles = () => surfaces(1, 4);

try {
  await sleep(1500);
  await ask({ cmd: 'settings.set', settings: { onboarded: true } });
  await sleep(1500);
  const start = bigSurfaces();
  const names = ['t1', 't2', 't3', 't4', 't5', 't6'];
  for (const n of names) { await ask({ cmd: 'open', text: `${base}/${n}`, newTab: true }); await sleep(1500); }
  for (const n of names) check(!!(await target(n)), `test setup: ${n} has a page`);
  await sleep(3000);
  const after = bigSurfaces();
  if (start < 3) console.log(`SKIP buffer count: no window-sized IOSurface at the start (${start}; no GPU drawing here)`);
  else check(after - start <= 4, `five hidden tabs hold no window-sized buffers (${start} at the start, ${after} with six tabs shown in turn; three a tab before)`);

  // Shown again, a hidden tab draws.
  const tab = (await ask({ cmd: 'state' })).tabs.find((t) => t.url === `${base}/t1`);
  await ask({ cmd: 'tab.activate', id: tab.id });
  const r = await evalOn(await target('t1'), `new Promise((r) => { let n = 0, go = true; const f = () => { n++; if (go) requestAnimationFrame(f); }; requestAnimationFrame(f); setTimeout(() => { go = false; r(JSON.stringify({ v: document.visibilityState, raf: n })); }, 1000); })`);
  check(r.v === 'visible' && r.raf > 10, `a tab shown again draws (${JSON.stringify(r)})`);
  const t1 = await target('t1');
  const ws = new WebSocket(t1.webSocketDebuggerUrl);
  await new Promise((ok) => (ws.onopen = ok));
  const shot = await Promise.race([new Promise((ok) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 7) ok((m.result?.data || '').length); }; ws.send(JSON.stringify({ id: 7, method: 'Page.captureScreenshot', params: { format: 'png' } })); }), sleep(8000).then(() => 0)]);
  ws.close();
  check(shot > 1000, `and gives a screenshot (${shot} bytes)`);
  await sleep(1500);
  const again = bigSurfaces();
  if (start >= 3) check(again - start <= 4, `the tab it replaced gave its buffers back (${again})`);

  // Last frames: one tab's tiles, then eight more tabs hidden one after the other.
  for (const n of ['t7', 't8', 't9', 't10', 't11', 't12']) { await ask({ cmd: 'open', text: `${base}/${n}`, newTab: true }); await sleep(1500); }
  await evalOn(await target('t2'), `{ const i = document.getElementById('i'); i.value = 'kept'; window.selected = 0; i.addEventListener('focus', () => window.selected++); true }`);
  await sleep(14000);
  const held = tiles();
  // Four to five tiles a page: the tab on screen and three hidden ones, and what Roar's own pages hold.
  if (held < 4) console.log(`SKIP tile count: no tile IOSurfaces (${held}; no GPU drawing here)`);
  else check(held <= 30, `eleven hidden tabs hold no tiles but the last few's (${held}; 56 before)`);
  const b = (await ask({ cmd: 'state' })).tabs.find((t) => t.url === `${base}/t2`);
  const shotOf = async (tg) => { const w = new WebSocket(tg.webSocketDebuggerUrl); await new Promise((ok) => (w.onopen = ok)); const n = await Promise.race([new Promise((ok) => { w.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 7) ok(m.error ? 0 : m.result.data.length); }; w.send(JSON.stringify({ id: 7, method: 'Page.captureScreenshot', params: { format: 'png' } })); }), sleep(8000).then(() => 0)]); w.close(); return n; };
  await ask({ cmd: 'agent.paint', url: `${base}/t3` });
  const hiddenShot = await shotOf(await target('t3'));
  check(hiddenShot > 1000, `an agent's screenshot of a tab whose frame went works (${hiddenShot} bytes)`);
  await ask({ cmd: 'tab.activate', id: b.id });
  await sleep(500);
  check((await evalOn(await target('t2'), `window.selected`)) === 0, 'showing it leaves the page\'s focus alone');
  const back = await evalOn(await target('t2'), `new Promise((r) => { let n = 0, go = true; const f = () => { n++; if (go) requestAnimationFrame(f); }; requestAnimationFrame(f); document.getElementById('i').focus(); document.execCommand('insertText', false, ' typed'); setTimeout(() => { go = false; r(JSON.stringify({ v: document.visibilityState, raf: n, text: document.getElementById('i').value, w: innerWidth })); }, 1000); })`);
  check(back.v === 'visible' && back.raf > 10 && back.w > 400, `a tab whose frame went draws again when shown (${JSON.stringify(back)})`);
  check(/kept/.test(back.text) && /typed/.test(back.text), 'with its page as it was, taking text');
  check((await shotOf(await target('t2'))) > 1000, 'and gives a screenshot');
} catch (e) { check(false, 'test run: ' + e.message); } finally {
  roar.kill('SIGTERM'); await sleep(1500); try { roar.kill('SIGKILL'); } catch {}
  web.close(); try { rmSync(data, { recursive: true, force: true }); } catch {}
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
