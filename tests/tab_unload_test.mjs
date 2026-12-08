// Hidden tabs give their memory back. Every tab ever shown kept its renderer for as long as it stayed open (a day of
// browsing: dozens of renderers, gigabytes). Now a tab hidden past Settings > Unload hidden tabs after (here
// ROAR_UNLOAD_HIDDEN_MINUTES, 15 s) loses its page and renderer but stays in the sidebar, and loads again when shown.
// Pinned tabs, tabs playing media and tabs with a changed form field stay loaded.
// Headless scratch Roar, driven over CDP.
// Usage: node tests/tab_unload_test.mjs <Roar.app>
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const app = resolve(process.argv[2]);
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-tab-unload-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// Each page holds ~40 MB, like a real web app, so its renderer's memory shows.
const heavy = `<script>window.big = Array.from({ length: 5e6 }, (_, i) => i * 1.5);</script>`;
const pages = {
  plain: (n) => `<title>${n}</title>${heavy}<p>${n}</p>`,
  media: (n) => `<title>${n}</title><canvas width=64 height=64></canvas><video muted autoplay loop></video><script>
    const c = document.querySelector('canvas'), x = c.getContext('2d'); let i = 0;
    setInterval(() => { x.fillStyle = 'hsl(' + (i++ * 10 % 360) + ',80%,50%)'; x.fillRect(0, 0, 64, 64); }, 50);
    const v = document.querySelector('video'); v.srcObject = c.captureStream(20); v.play();</script>`,
  form: (n) => `<title>${n}</title>${heavy}<input id=q value="">`,
};
const web = createServer((req, res) => {
  const name = req.url.slice(1);
  res.setHeader('content-type', 'text/html');
  res.end((pages[name.replace(/\d+$/, '')] || pages.plain)(name));
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs', '--disable-backgrounding-occluded-windows'],
  { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_UNLOAD_HIDDEN_MINUTES: '0.25' }, stdio: 'ignore' });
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
const tabOf = async (name) => (await ask({ cmd: 'state' })).tabs.find((t) => t.url === `${base}/${name}`);

// The scratch Roar's renderer processes and their memory.
function renderers() {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command=']).toString().trim().split('\n').map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/); return { pid: +m[1], ppid: +m[2], rss: +m[3], cmd: m[4] }; });
  const out = [];
  const walk = (pp) => { for (const r of rows) if (r.ppid === pp) { if (/--type=renderer/.test(r.cmd) && !/--extension-process/.test(r.cmd)) out.push(r); walk(r.pid); } };
  walk(roar.pid);
  return { count: out.length, mb: Math.round(out.reduce((s, r) => s + r.rss, 0) / 1024) };
}

try {
  await sleep(1500);
  await ask({ cmd: 'settings.set', settings: { onboarded: true } });
  // Each tab is shown once (so it has a renderer), then the last one stays in front.
  const names = ['plain1', 'plain2', 'plain3', 'media', 'form', 'pinned', 'front'];
  for (const n of names) { await ask({ cmd: 'open', text: `${base}/${n}`, newTab: true }); await sleep(900); }
  await ask({ cmd: 'tab.pin', id: (await tabOf('pinned')).id, pinned: true });
  await evalOn(await target('form'), `document.getElementById('q').value = 'a draft'; 1`);
  const playing = await evalOn(await target('media'), `(() => { const v = document.querySelector('video'); return !v.paused; })()`);
  check(playing === true, 'test setup: the media tab plays its video');
  for (const n of names) check(!!(await target(n)), `test setup: ${n} has a page`);
  const before = renderers();

  // Hidden past the unload time (15 s, checked every 3.75 s): the plain tabs go, the others stay.
  await sleep(22000);
  const after = renderers();
  for (const n of ['plain1', 'plain2', 'plain3']) {
    const t = await tabOf(n);
    check(!(await target(n)), `${n}, hidden past the unload time, has no page any more`);
    check(t && t.unloaded === true && t.title === n, `${n} stays in the sidebar with its title, marked unloaded (${JSON.stringify(t && { title: t.title, unloaded: t.unloaded })})`);
  }
  check(!!(await target('media')), 'a tab playing video stays loaded');
  check(!!(await target('form')), 'a tab with a changed form field stays loaded');
  check(!!(await target('pinned')), 'a pinned tab stays loaded');
  check(!!(await target('front')), 'the tab on screen stays loaded');
  check(after.count <= before.count - 3, `three renderers fewer (${before.count} renderers ${before.mb} MB -> ${after.count} renderers ${after.mb} MB)`);

  // Shown again: it loads at its address.
  await ask({ cmd: 'tab.activate', id: (await tabOf('plain1')).id });
  let back = null;
  for (let i = 0; i < 20 && !back; i++) { await sleep(500); back = await target('plain1'); }
  const title = back ? await evalOn(back, 'document.title') : '';
  check(title === 'plain1', `showing an unloaded tab loads its page again (${title})`);
  check((await tabOf('plain1'))?.unloaded === false, 'and it is no longer marked unloaded');
  const tabs = (await ask({ cmd: 'state' })).tabs.filter((t) => t.url.startsWith(base)).length;
  check(tabs === names.length, `no tab was lost or doubled (${tabs} of ${names.length})`);
} catch (e) { check(false, 'test run: ' + e.message); }
try { roar.kill('SIGKILL'); } catch {}
web.close();
await sleep(300);
rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
