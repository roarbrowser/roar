// Agents' new_page on Linux opens a Roar tab in the background, and take_screenshot of it returns the page. The tab's
// window was once never shown through CefWindow, so its compositor stayed off and every capture waited forever.
// Usage (needs a DISPLAY): node tests/linux_new_page_test.mjs <Roar executable>
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { inflateSync } from 'node:zlib';

const root = join(import.meta.dirname, '..');
const data = mkdtempSync(join(tmpdir(), 'roar-newpage-'));
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const colour = (i) => [20 * i + 10, 200 - 15 * i, (i * 67) % 256];
const web = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<title>t</title><body style="margin:0;background:rgb(${colour(+req.url.slice(2))})">`); }).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;
// The top left pixel: the first one of a scanline is stored as it is, whatever the PNG filter (nothing left of or above it).
const pixel = (b64) => {
  const b = Buffer.from(b64, 'base64'), parts = [];
  for (let p = 8; p < b.length; p += 12 + b.readUInt32BE(p)) if (b.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(b.subarray(p + 8, p + 8 + b.readUInt32BE(p)));
  return [...inflateSync(Buffer.concat(parts)).subarray(1, 4)];
};

const env = { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data };
const roar = spawn(resolve(process.argv[2]), ['--disable-gpu'], { env, stdio: 'ignore' });
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
let mcp;
try {
  for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }
  await sleep(2000);
  const activeTab = async () => {
    const ws = new WebSocket((await list()).find((x) => x.url.includes('sidebar.html')).webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `ask({cmd:'state'}).then((s) => JSON.stringify((typeof s === 'string' ? JSON.parse(s) : s).tabs.find((t) => t.active)?.id))`, awaitPromise: true, returnByValue: true } })); });
    ws.close();
    return r.result?.result?.value;
  };
  mcp = spawn(process.execPath, [join(root, 'mcp/roar-mcp.mjs')], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waits = new Map();
  let n = 0;
  createInterface({ input: mcp.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waits.get(m.id)?.(m); } catch {} });
  const rpc = (method, params) => new Promise((ok) => { const id = ++n; waits.set(id, ok); setTimeout(() => ok({ hung: true }), 20000); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (name, args) => {
    const t0 = Date.now(), m = await rpc('tools/call', { name, arguments: args }), content = m.result?.content ?? [];
    return { ms: Date.now() - t0, err: m.hung ? 'hung' : m.result?.isError ? 'error' : '', image: content.find((c) => c.type === 'image')?.data, text: content.map((c) => c.text ?? '').join('\n') };
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'new-page-test', version: '1' } });
  await call('list_pages', {});
  const front = await activeTab(), pages = [];
  const shot = async (i, what) => {
    const r = await call('take_screenshot', { pageId: pages[i] });
    check(r.image && r.ms < 5000 && pixel(r.image).every((v, k) => Math.abs(v - colour(i)[k]) <= 3), `${what} ${i}: the screenshot shows the page (${r.err || r.ms + ' ms'})`);
  };
  for (let i = 1; i <= 3; i++) {
    const r = await call('new_page', { url: `${site}/?${i}` });
    pages[i] = Number(r.text.split('\n').find((l) => l.includes(`${site}/?${i}`))?.split(':')[0]);
    check(!r.err && pages[i], `new_page ${i}${r.err ? ': ' + r.text.slice(0, 120) : ''}`);
    if (pages[i]) await shot(i, 'new tab');
  }
  check((await activeTab()) === front, 'the tab in front stays in front');
  await sleep(4000);
  if (pages[1]) await shot(1, 'tab hidden for a while');
} catch (e) {
  check(false, String(e.stack || e));
} finally {
  mcp?.kill('SIGKILL');
  roar.kill('SIGTERM');
  web.close();
  await sleep(1500);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
