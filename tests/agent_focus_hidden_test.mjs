// Tabs out of sight must stay hidden to Chromium (visibilityState "hidden", no animation frames) while an agent is
// connected. chrome-devtools-mcp turned on focus emulation for every page it attached to, and Chromium counts that
// as capturing the page, so one long-lived roar-mcp connection kept every tab drawing 60 frames a second and holding
// its GPU tiles (2.7 GB in the GPU process after a day). roar-mcp now emulates focus only on a page it acts on, and
// lets go ROAR_MCP_FOCUS_IDLE_MS after its last tool call there.
// Tabs an agent opens in the background (new_page, a raw CDP createTarget, a link its click opens behind) get their
// window unshown; Chromium never saw them hide, so they stayed "visible" and drawing until the person first showed
// them. Roar now puts such a window on screen for a moment, unseen, so Chromium marks the page hidden.
// Usage: node tests/agent_focus_hidden_test.mjs <Roar.app> [--compiled]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { cdpAuth } from './cdp_auth.mjs';

const app = process.argv[2];
const compiled = process.argv.includes('--compiled');
const root = join(import.meta.dirname, '..');
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-agent-focus-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const env = { ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data };
const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ...env }, stdio: 'ignore' });
let mcp;
const cleanup = () => { try { mcp?.kill('SIGKILL'); } catch {} try { roar.kill('SIGKILL'); } catch {} rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }

const evalIn = async (target, expression) => {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } })); });
  ws.close();
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
};
const ev = async (expression) => evalIn((await list()).find((x) => x.url.includes('sidebar.html')), expression);
// Each page counts its own animation frames.
const page = (n) => `data:text/html,<title>${n}</title><script>window.f=0;(function t(){f++;requestAnimationFrame(t)})()</script>`;
const open = async (...names) => { for (const n of names) { await ev(`ask({ cmd: 'open', text: ${JSON.stringify(page(n))}, newTab: true })`); await sleep(500); } await sleep(800); };
const id = (n) => `state.tabs.find((t) => t.title === '${n}').id`;
const activate = async (n) => { await ev(`ask({ cmd: 'tab.activate', id: ${id(n)} })`); await sleep(1200); };
// The page's visibility and how many frames it drew in one second, read over a plain CDP session (no emulation).
const probe = async (n) => {
  const t = (await list()).find((x) => x.type === 'page' && x.title === n);
  if (!t) throw new Error(`no page target titled ${n}`);
  return evalIn(t, `(async () => { const a = f; await new Promise((r) => setTimeout(r, 1000)); return { vis: document.visibilityState, fps: f - a }; })()`);
};
const hidden = (p) => p.vis === 'hidden' && p.fps <= 2;
const drawing = (p) => p.vis === 'visible' && p.fps >= 10;

// One roar-mcp connection, as an agent has it.
async function connect(extra) {
  const cmd = compiled ? [join(app, 'Contents/Resources/roar-mcp'), []] : [process.execPath, [join(root, 'mcp/roar-mcp.mjs')]];
  mcp = spawn(cmd[0], cmd[1], { env: { ...process.env, ...env, ...extra }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waits = new Map();
  let n = 0;
  createInterface({ input: mcp.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waits.get(m.id)?.(m); } catch {} });
  const rpc = (method, params, ms = 30000) => new Promise((ok) => { const i = ++n; waits.set(i, ok); setTimeout(() => ok({ hung: true }), ms); mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
  const call = async (name, args = {}) => (((await rpc('tools/call', { name, arguments: args })).result?.content) ?? []).map((c) => c.text ?? '').join('\n');
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'focus-test', version: '1' } });
  await rpc('tools/list', {});
  return call;
}

try {
  await sleep(1500);
  const st = await ev(`ask({cmd:'state'})`);
  for (const s of st.spaces) await ev(`ask({cmd:'space.agents',id:${s.id},on:true})`);
  await open('A', 'B', 'C');
  await activate('B');
  let a = await probe('A'), b = await probe('B');
  check(drawing(b), `the shown tab is visible and drawing (${JSON.stringify(b)})`);
  check(hidden(a), `a tab switched away from is hidden and draws nothing (${JSON.stringify(a)})`);

  const call = await connect({ ROAR_MCP_FOCUS_IDLE_MS: '4000' });
  const pages = await call('list_pages');
  const pid = (n) => Number(pages.match(new RegExp(`^(\\d+): ${n} \\(`, 'm'))?.[1]);
  check(pid('A') > 0 && pid('B') > 0 && pid('C') > 0, `test setup: the agent lists the three tabs`);
  await sleep(1500);
  a = await probe('A');
  const c0 = await probe('C');
  check(hidden(a) && hidden(c0), `an agent attaching leaves hidden tabs hidden (${JSON.stringify(a)} ${JSON.stringify(c0)})`);

  // Work on the shown tab: the hidden ones stay hidden.
  await call('evaluate_script', { pageId: pid('B'), function: '() => document.title' });
  a = await probe('A');
  check(hidden(a), `acting on the shown tab leaves the others hidden (${JSON.stringify(a)})`);

  // Work on a background tab: it has focus (emulated) while the agent uses it.
  const focus = await call('evaluate_script', { pageId: pid('A'), function: '() => document.hasFocus()' });
  check(/true/.test(focus), `a background tab the agent acts on has focus (${focus.replace(/\s+/g, ' ').slice(0, 80)})`);
  const c1 = await probe('C');
  check(hidden(c1), `a tab the agent never touched stays hidden meanwhile (${JSON.stringify(c1)})`);

  // Once the agent leaves it alone, it goes back to hidden with the connection still open.
  await sleep(5000);
  a = await probe('A');
  check(hidden(a), `after the idle time the agent's background tab is hidden again (${JSON.stringify(a)})`);
  b = await probe('B');
  check(drawing(b), `the shown tab keeps drawing (${JSON.stringify(b)})`);

  // Tabs opened in the background for an agent, never shown: hidden once loaded, with no tool call on them.
  const opened = await call('new_page', { url: page('AgentBg'), background: true });
  check(/AgentBg/.test(opened), `test setup: the agent opened a background page`);
  await sleep(5500);
  const ag = await probe('AgentBg');
  check(hidden(ag), `an agent's background new_page is hidden and draws nothing once the agent leaves it (${JSON.stringify(ag)})`);
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const bws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => (bws.onopen = r));
  await new Promise((ok) => { bws.onmessage = (e) => { if (JSON.parse(e.data).id === 1) ok(); }; bws.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: page('RawBg'), background: true } })); });
  bws.close();
  await sleep(2500);
  const raw = await probe('RawBg');
  check(hidden(raw), `a background tab from a plain CDP createTarget is hidden and draws nothing (${JSON.stringify(raw)})`);
  // The agent's click on a link that opens a new tab: the tab opens behind and stays hidden.
  // Plain http pages: pages may not open data: URLs, and roar-mcp names the page it drives by its URL.
  const web = createServer((q, s) => {
    s.setHeader('content-type', 'text/html');
    s.end(q.url === '/linker' ? '<title>Linker</title><a href="/behind" target="_blank">go</a>'
      : decodeURIComponent(page('Behind').slice('data:text/html,'.length)));
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  web.unref();
  const behind = `http://127.0.0.1:${web.address().port}/linker`;
  const made = await call('new_page', { url: behind, background: true });
  const linker = Number(made.match(/^(\d+): .*\[selected\]$/m)?.[1]);
  const snap = await call('take_snapshot', { pageId: linker });
  const uid = snap.match(/uid=(\S+) link "go"/)?.[1];
  await sleep(2500);  // Roar marks the tab the agent drives on its next poll (every second).
  await call('click', { pageId: linker, uid });
  await sleep(4500);
  const be = await probe('Behind').catch((e) => ({ error: e.message }));
  check(hidden(be), `a tab the agent's click opened behind is hidden and draws nothing (${JSON.stringify(be)})`);
  b = await probe('B');
  check(drawing(b), `the person's shown tab is still the one drawing (${JSON.stringify(b)})`);
} catch (e) { check(false, 'test run: ' + e.message); } finally { cleanup(); }
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
