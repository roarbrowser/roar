// An agent connection records network requests and console messages only for pages it works with. chrome-devtools-mcp
// made a network and console collector (and a DevTools universe) for every page it could see, which in Roar is every
// tab in the browser, so each long-lived roar-mcp connection kept hundreds of MB of the person's own busy tabs
// (mail, dashboards) it never touched. Now a page records from the agent's first tool call on it (new_page records
// from the start, as do pop-ups of a recorded page) and stops ROAR_MCP_RECORD_IDLE_MS after its last call there.
// Headless scratch Roar, roar-mcp from source (or the app's with --compiled).
// Usage: node tests/agent_record_lazy_test.mjs <Roar.app> [--compiled]
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { cdpAuth } from './cdp_auth.mjs';

const app = resolve(process.argv[2]);
const compiled = process.argv.includes('--compiled');
const root = join(import.meta.dirname, '..');
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-agent-record-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// A busy tab: a console line and a request every 50 ms, each carrying a few KB, like a mail or dashboard tab.
const busy = (n) => `<title>${n}</title><script>let i=0;const pad='x'.repeat(4000);
  setInterval(()=>{i++;console.log('${n} tick '+i+' '+pad);fetch('/ping?${n}='+i).catch(()=>{});},50);</script>`;
const web = createServer((req, res) => {
  const name = req.url.slice(1).split('?')[0];
  res.setHeader('content-type', 'text/html');
  if (name === 'ping') return void res.end('x'.repeat(2000));
  // The agent's pop-up: logs every 100 ms, so it shows whether it recorded before the agent first looked at it.
  if (name.startsWith('pop')) return void res.end(`<title>${name}</title><script>let i=0;setInterval(()=>console.log('${name} tick '+(++i)),100);</script>`);
  if (name.startsWith('own')) return void res.end(`<title>${name}</title><script>console.log('${name} loaded');fetch('/ping?${name}=load');</script>`);
  res.end(busy(name));
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

const env = { ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data };
const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs', '--disable-backgrounding-occluded-windows'], { env: { ...process.env, ...env }, stdio: 'ignore' });
let mcp;
const cleanup = () => { const kids = tree(); try { mcp?.kill('SIGKILL'); } catch {} for (const p of kids) { try { process.kill(p.pid, 'SIGKILL'); } catch {} } try { roar.kill('SIGKILL'); } catch {} web.close(); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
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

// The connection's processes (roar-mcp, its inner copy and chrome-devtools-mcp), found by parent pid.
function tree() {
  if (!mcp?.pid) return [];
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const out = [];
  const walk = (pid) => { for (const [p, pp, rss] of rows) if (pp === pid) { out.push({ pid: p, rss }); walk(p); } };
  walk(mcp.pid);
  return out;
}
const rssMb = () => Math.round(Math.max(0, ...tree().map((p) => p.rss)) / 1024);

async function connect(extra) {
  const cmd = compiled ? [join(app, 'Contents/Resources/roar-mcp'), []] : [process.execPath, [join(root, 'mcp/roar-mcp.mjs')]];
  mcp = spawn(cmd[0], cmd[1], { env: { ...process.env, ...env, ...extra }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waits = new Map();
  let n = 0;
  createInterface({ input: mcp.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waits.get(m.id)?.(m); } catch {} });
  const rpc = (method, params, ms = 30000) => new Promise((ok) => { const i = ++n; waits.set(i, ok); setTimeout(() => ok({ hung: true }), ms); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const call = async (name, args = {}) => (((await rpc('tools/call', { name, arguments: args })).result?.content) ?? []).map((c) => c.text ?? '').join('\n');
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'record-test', version: '1' } });
  await rpc('tools/list', {});
  return call;
}
const count = (text, re) => (text.match(re) ?? []).length;

try {
  await sleep(1500);
  const st = await ev(`ask({cmd:'state'})`);
  for (const s of st.spaces) await ev(`ask({cmd:'space.agents',id:${s.id},on:true})`);
  // The person's own busy tabs, open before and during the agent's session.
  for (const n of ['mailA', 'dashB', 'feedC']) { await ev(`ask({ cmd: 'open', text: ${JSON.stringify(`${base}/${n}`)}, newTab: true })`); await sleep(400); }
  await sleep(1500);

  const call = await connect({ ROAR_MCP_RECORD_IDLE_MS: '6000' });
  const pages = await call('list_pages');
  const pid = (n) => Number(pages.match(new RegExp(`^(\\d+): ${n} \\(`, 'm'))?.[1]);
  check(pid('mailA') > 0 && pid('dashB') > 0 && pid('feedC') > 0, `test setup: the agent lists the three busy tabs`);
  const rss0 = rssMb();

  // 8 s of the person's tabs logging and fetching every 50 ms (about 160 lines and requests each).
  await sleep(8000);
  const rss1 = rssMb();
  console.log(`     connection RSS ${rss0} MB after list_pages, ${rss1} MB after 8 s of untouched busy tabs`);

  // The agent's first look at a tab it never touched holds only what came after that look, not the 8 s before it.
  const A = { pageId: pid('mailA') };
  await call('select_page', A);
  const firstLog = await call('list_console_messages', A);
  const firstNet = await call('list_network_requests', A);
  const logs0 = count(firstLog, /mailA tick/g), reqs0 = count(firstNet, /\/ping\?mailA=/g);
  check(logs0 < 40, `an untouched busy tab's console history before the agent's first call is not kept (${logs0} lines)`);
  check(reqs0 < 40, `an untouched busy tab's requests before the agent's first call are not kept (${reqs0} requests)`);

  // From then on the page records as before.
  await sleep(2500);
  const log1 = await call('list_console_messages', A);
  const net1 = await call('list_network_requests', A);
  if (process.env.DBG) console.log('LOG1', log1.slice(0, 1200), 'NET1', net1.slice(0, 1200));
  const logs1 = count(log1, /mailA tick/g), reqs1 = count(net1, /\/ping\?mailA=/g);
  check(logs1 >= 25 && logs1 > logs0, `once the agent works with the tab its console messages are recorded (${logs0} -> ${logs1})`);
  check(reqs1 >= 25 && reqs1 > reqs0, `once the agent works with the tab its requests are recorded (${reqs0} -> ${reqs1})`);
  const reqid = Number(net1.match(/reqid=(\d+) GET [^\n]*\/ping\?mailA=/)?.[1]);
  const one = reqid ? await call('get_network_request', { ...A, reqid }) : '';
  check(/\/ping\?mailA=/.test(one), `get_network_request reads a recorded request (reqid ${reqid})`);
  const msgid = Number(log1.match(/msgid=(\d+)[^\n]*mailA tick/)?.[1]);
  const msg = msgid ? await call('get_console_message', { ...A, msgid }) : '';
  check(/mailA tick/.test(msg), `get_console_message reads a recorded message (msgid ${msgid})`);

  // A page the agent opens records from its first load.
  const opened = await call('new_page', { url: `${base}/ownD`, background: true });
  const D = { pageId: Number(opened.match(/^(\d+): ownD \(/m)?.[1]) };
  const ownLog = await call('list_console_messages', D);
  const ownNet = await call('list_network_requests', D);
  if (process.env.DBG) console.log('OWN', D, ownLog.slice(0, 800), ownNet.slice(0, 800));
  check(/ownD loaded/.test(ownLog), `a page the agent opens has its load-time console message`);
  check(/\/ownD\b/.test(ownNet) && /ping\?ownD=load/.test(ownNet), `a page the agent opens has its load-time requests`);

  // A pop-up that page opens is the agent's too.
  await call('evaluate_script', { ...D, function: `() => { window.open(${JSON.stringify(`${base}/popE`)}); return 1; }` });
  await sleep(2000);
  const pages2 = await call('list_pages');
  const popId = Number(pages2.match(/^(\d+): popE \(/m)?.[1]);
  if (popId > 0) {
    const popLog = await call('list_console_messages', { pageId: popId });
    const pops = count(popLog, /popE tick/g);
    check(pops >= 8, `a pop-up the agent's page opened recorded before the agent first looked at it (${pops} lines)`);
  } else {
    check(false, `the agent's pop-up shows in list_pages (${pages2.replace(/\s+/g, ' ').slice(0, 200)})`);
  }

  // Left alone past the idle time, a page stops recording and the next call starts afresh.
  await sleep(9000);
  const log2 = await call('list_console_messages', A);
  const logs2 = count(log2, /mailA tick/g);
  check(logs2 < 40, `after the idle time the tab's old messages are dropped (${logs2} lines, recording restarted)`);

  // The tabs the agent never touched cost the connection nothing meanwhile: its memory barely moved.
  check(rss1 - rss0 < 60, `the connection's memory stays flat while busy tabs it never touched run (${rss0} -> ${rss1} MB)`);
} catch (e) { check(false, 'test run: ' + e.message); } finally { cleanup(); }
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
