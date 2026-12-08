// A roar-mcp connection gives its memory back once its agent is done with it. Two ways it used to hold it for hours:
// - The agent is gone but stdin stays open (a wrapper or another process inherited the pipe): the connection never
//   heard the end, so roar-mcp and its chrome-devtools-mcp (Puppeteer, a page object per Roar tab) lived on.
//   Now roar-mcp watches the agent's pid and ends as if stdin had closed.
// - The client keeps the connection but stops calling (opencode serve keeps its MCP servers for its whole life, a
//   Claude Code session left open): now after ROAR_MCP_SLEEP_MINUTES with nothing to do and none of the agent's pages
//   open, chrome-devtools-mcp stops, and the next call starts a fresh one that works like the first.
// Headless scratch Roar, roar-mcp from source (or the app's with --compiled).
// Usage: node tests/agent_bridge_end_test.mjs <Roar.app> [--compiled]
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { cdpAuth } from './cdp_auth.mjs';

const app = resolve(process.argv[2]);
const compiled = process.argv.includes('--compiled');
const root = join(import.meta.dirname, '..');
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-bridge-end-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const web = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<title>${req.url.slice(1)}</title><p>${req.url}</p>`); }).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

const env = { ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data };
const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs', '--disable-backgrounding-occluded-windows'], { env: { ...process.env, ...env }, stdio: 'ignore' });
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }
const ev = async (expression) => {
  const t = (await list()).find((x) => x.url.includes('sidebar.html'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); });
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
};

const rows = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
// pid and every process under it.
function tree(pid) {
  const all = rows(), out = [];
  const me = all.find(([p]) => p === pid);
  if (me) out.push({ pid, rss: me[2] });
  const walk = (pp) => { for (const [p, ppp, rss] of all) if (ppp === pp) { out.push({ pid: p, rss }); walk(p); } };
  walk(pid);
  return out;
}
const mb = (procs) => Math.round(procs.reduce((s, p) => s + p.rss, 0) / 1024);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const spawned = [];
const cleanup = () => {
  for (const pid of spawned) for (const p of tree(pid)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
  try { roar.kill('SIGKILL'); } catch {}
  web.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};

const mcpCmd = () => compiled ? [join(app, 'Contents/Resources/roar-mcp'), []] : [process.execPath, [join(root, 'mcp/roar-mcp.mjs')]];
// A JSON-RPC client over a process's stdio. wrap: roar-mcp runs under a small node "agent" that hands it its own stdin
// and stdout, and that stdin is a FIFO the test keeps open, so the agent dying leaves roar-mcp's stdin open (as a
// pipe another process inherited would). A plain pipe would not do: node closes a child's stdin pipe when it exits.
let fifos = 0;
function connect(extra, wrap) {
  const [cmd, args] = mcpCmd();
  let p, send;
  if (wrap) {
    const fifo = join(data, `stdin-${++fifos}.fifo`);
    execFileSync('mkfifo', [fifo]);
    const fd = openSync(fifo, 'r+');  // Read-write: opening never blocks, and the write end stays open with the test.
    p = spawn(process.execPath, ['-e', `require('child_process').spawn(${JSON.stringify(cmd)}, ${JSON.stringify(args)}, { stdio: ['inherit', 'inherit', 'ignore'] }); setInterval(() => {}, 1e9);`], { env: { ...process.env, ...env, ...extra }, stdio: [fd, 'pipe', 'ignore'] });
    send = (s) => writeSync(fd, s);
  } else {
    p = spawn(cmd, args, { env: { ...process.env, ...env, ...extra }, stdio: ['pipe', 'pipe', 'ignore'] });
    send = (s) => p.stdin.write(s);
  }
  spawned.push(p.pid);
  const waits = new Map();
  let n = 0;
  createInterface({ input: p.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waits.get(m.id)?.(m); } catch {} });
  const rpc = (method, params, ms = 30000) => new Promise((ok) => { const i = ++n; waits.set(i, ok); setTimeout(() => ok({ hung: true }), ms); send(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const call = async (name, args = {}) => { const r = await rpc('tools/call', { name, arguments: args }); return { text: ((r.result?.content) ?? []).map((c) => c.text ?? '').join('\n'), error: !!r.result?.isError || !!r.hung }; };
  return { p, rpc, call, init: async () => { await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bridge-end-test', version: '1' } }); await rpc('tools/list', {}); } };
}
// roar-mcp's own pid (the outer one) and its chrome-devtools-mcp child (run from source, node retitles it "chrome-devtools-mcp").
const mcpPid = (under) => tree(under).map((x) => x.pid).find((pid) => pid !== under && /roar-mcp/.test(execFileSync('ps', ['-o', 'command=', '-p', String(pid)]).toString()));
const devtools = (pid) => tree(pid).filter((x) => x.pid !== pid && /chrome-devtools-mcp(?!.*watchdog)/.test((() => { try { return execFileSync('ps', ['-o', 'command=', '-p', String(x.pid)]).toString(); } catch { return ''; } })()));

try {
  await sleep(1500);
  const st = await ev(`ask({cmd:'state'})`);
  for (const s of st.spaces) await ev(`ask({cmd:'space.agents',id:${s.id},on:true})`);
  await ev(`ask({ cmd: 'open', text: ${JSON.stringify(`${base}/mine`)}, newTab: true })`);
  await sleep(1500);

  // 1. The agent dies; the pipes stay open (the test holds them). roar-mcp must notice and end with its child.
  {
    const c = connect({}, true);
    await c.init();
    const pages = await c.call('list_pages');
    check(/mine/.test(pages.text), 'test setup: the wrapped connection lists the person\'s tab');
    const pid = mcpPid(c.p.pid);
    spawned.push(pid);  // Once its agent is gone it no longer sits under the agent's pid.
    const kids = devtools(pid);
    check(pid > 0 && kids.length === 1, `test setup: roar-mcp ${pid} runs one chrome-devtools-mcp (${kids.map((k) => k.pid)})`);
    const before = mb(tree(pid));
    c.p.kill('SIGKILL');  // The agent, gone without closing anything.
    let gone = false;
    for (let i = 0; i < 20 && !gone; i++) { await sleep(500); gone = !alive(pid) && kids.every((k) => !alive(k.pid)); }
    check(gone, `roar-mcp and its chrome-devtools-mcp end within 10 s of their agent dying, with stdin still open (${before} MB before; now ${mb(tree(pid))} MB alive)`);
  }

  // 2. A connection left open but quiet: chrome-devtools-mcp stops after the sleep time, and comes back on the next call.
  {
    const c = connect({ ROAR_MCP_SLEEP_MINUTES: '0.05' });  // 3 s.
    await c.init();
    const first = await c.call('list_pages');
    check(/mine/.test(first.text), 'test setup: the connection lists the person\'s tab');
    const pid = c.p.pid;
    if (process.env.DBG) for (const x of tree(pid)) console.log('   ', x.pid, execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(x.pid)]).toString().slice(0, 200));
    const busyMb = mb(tree(pid));
    check(devtools(pid).length === 1, 'test setup: chrome-devtools-mcp runs while the agent works');

    // Its own page open: it stays awake, even past the sleep time.
    const opened = await c.call('new_page', { url: `${base}/agent-page`, background: true });
    const own = Number(opened.text.match(/^(\d+): agent-page \(/m)?.[1]);
    check(own > 0, `test setup: the agent opens a page (${opened.text.slice(0, 120).replace(/\s+/g, ' ')})`);
    await sleep(6000);
    check(devtools(pid).length === 1, 'with one of its pages open, the connection stays awake past the sleep time');

    // Done: its pages close, then it goes to sleep.
    await c.call('notify_user', { title: 'Finished', level: 'done' });
    let asleep = false;
    for (let i = 0; i < 20 && !asleep; i++) { await sleep(500); asleep = devtools(pid).length === 0; }
    await sleep(1500);
    const sleepMb = mb(tree(pid));
    check(asleep && alive(pid), `after its done card and the sleep time, chrome-devtools-mcp has stopped and roar-mcp still runs (${busyMb} MB -> ${sleepMb} MB)`);
    const ping = await c.rpc('ping', {}, 5000);
    check(ping.result && !ping.hung && devtools(pid).length === 0, 'a ping while asleep is answered without waking it');

    // The next call wakes it and works like before.
    const again = await c.call('list_pages');
    check(!again.error && /mine/.test(again.text), `the next call starts chrome-devtools-mcp again and lists pages (${again.text.slice(0, 120).replace(/\s+/g, ' ')})`);
    check(devtools(pid).length === 1, 'one chrome-devtools-mcp runs again');
    const next = await c.call('new_page', { url: `${base}/after-sleep`, background: true });
    const nid = Number(next.text.match(/^(\d+): after-sleep \(/m)?.[1]);
    const read = nid > 0 ? await c.call('evaluate_script', { pageId: nid, function: '() => document.title' }) : { text: '' };
    check(nid > 0 && /after-sleep/.test(read.text), `after waking, the agent opens and reads a page of its own (${read.text.slice(0, 80).replace(/\s+/g, ' ')})`);
    c.p.stdin.end();
    for (let i = 0; i < 20 && alive(pid); i++) await sleep(500);
    check(!alive(pid), 'closing stdin still ends the connection');
  }
} catch (e) { check(false, 'test run: ' + e.message); } finally { cleanup(); }
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
