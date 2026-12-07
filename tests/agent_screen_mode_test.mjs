// Settings > Agents > Where agents browse, enforced (Controller::AgentScreenMode, roar-mcp modeGate/refresh):
// With you: agents' tabs open in the person's own Roar session, never the hidden one. In the background: the person's
// Roar gives agents no tab and shows them none of its pages; a live roar-mcp session moves to the hidden Roar (its pages
// in the person's Roar close), and back when the setting flips back.
// Starts headless scratch Roars; ROAR_TEST_AS_PERSON=1 makes the first one act as the person's Roar.
// Usage: node tests/agent_screen_mode_test.mjs <Roar binary>
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
const app = join(bin, '..', '..', '..');
const root = join(import.meta.dirname, '..');
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-screen-')));
const hidden = realpathSync(mkdtempSync(join(tmpdir(), 'roar-screen-hidden-')));
cdpAuth(data);
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const port = await freePort(), hlPort = await freePort();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const web = createServer((req, res) => res.end(`<title>${req.url.slice(1)}</title>${req.url}`)).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_TEST_AS_PERSON: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
const conns = [];
const killHidden = () => { try { for (const pid of execFileSync('lsof', ['-ti', `tcp:${hlPort}`, '-sTCP:LISTEN']).toString().split(/\s+/).filter(Boolean)) process.kill(Number(pid), 'SIGKILL'); } catch {} };
const cleanup = () => {
  for (const c of conns) try { c.p.kill('SIGKILL'); } catch {}
  try { roar.kill('SIGKILL'); } catch {}
  killHidden();
  web.close();
  for (const d of [data, hidden]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }

async function sidebar(expr) {
  const t = (await list()).find((x) => x.url.includes('sidebar.html'));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } })); });
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
}
// fixed: ROAR_CDP_PORT pins the scratch Roar. Without it roar-mcp follows the setting: the scratch Roar (its cdp-port
// file) for With you, a hidden scratch Roar on hlPort for In the background.
function connect(fixed = true) {
  const env = { ...process.env, ROAR_DATA_DIR: data, ROAR_APP: app, ROAR_MCP_HEADLESS_PORT: hlPort, ROAR_MCP_HEADLESS_DIR: hidden };
  if (fixed) env.ROAR_CDP_PORT = port;
  const p = spawn(process.execPath, [join(root, 'mcp/roar-mcp.mjs')], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waits = new Map();
  let n = 0;
  createInterface({ input: p.stdout }).on('line', (l) => { try { const m = JSON.parse(l); waits.get(m.id)?.(m); } catch {} });
  const rpc = (method, params) => new Promise((ok) => { const id = ++n; waits.set(id, ok); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const call = async (name, args = {}) => { const m = await rpc('tools/call', { name, arguments: args }); return { err: !!m.result?.isError, text: (m.result?.content ?? []).map((c) => c.text).join('\n') }; };
  const c = { p, rpc, call };
  conns.push(c);
  return c;
}
const state = () => sidebar(`ask({cmd:'state'})`);
const tabOf = (st, path) => st.tabs.find((x) => x.url.endsWith(path));
const idOf = (text, path) => Number(text.split('\n').find((l) => /^\d+: /.test(l) && l.includes(path))?.split(':')[0]);
const eval1 = (c, pageId) => c.call('evaluate_script', { pageId, function: '() => location.pathname' });
const setHeadless = async (on) => {
  await sidebar(`ask({cmd:'settings.set',settings:{agentHeadless:${on}}})`);
  // roar-mcp reads state.json: wait for the save.
  for (let i = 0; i < 40; i++) {
    try { if ((JSON.parse(readFileSync(join(data, 'state.json'), 'utf8')).settings?.agentHeadless === true) === on) return; } catch {}
    await sleep(250);
  }
};

try {
  await sleep(1500);
  let st = await state();
  for (const s of st.spaces) await sidebar(`ask({cmd:'space.agents',id:${s.id},on:true})`);
  await sidebar(`ask({cmd:'run',id:'open:${site}/p1'})`);
  await sleep(1200);
  const A = connect(), B = connect();
  for (const c of [A, B]) await c.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'screen-test', version: '1' } });

  // 1. With you: agents' tabs, background ones included, go in the person's session; several agents at once.
  const a1 = await A.call('new_page', { url: `${site}/a1` });
  const b1 = await B.call('new_page', { url: `${site}/b1`, background: true });
  st = await state();
  check(!a1.err && !b1.err && tabOf(st, '/a1') && tabOf(st, '/b1'), `two agents open tabs in the person's session (${a1.err ? a1.text : b1.err ? b1.text : 'ok'})`);
  check(tabOf(st, '/p1')?.active, 'the person\'s tab stays in front');
  const pl = (await A.call('list_pages')).text;
  check(!(await eval1(A, idOf(pl, '/p1'))).err && !(await eval1(A, idOf(pl, '/a1'))).err, 'A acts on its own tab and the person\'s');

  // 2. In the background, pinned to the person's Roar: no tab there for agents, and none of theirs.
  await setHeadless(true);
  const ohl = await A.call('new_page', { url: `${site}/bg1` });
  check(ohl.err && /background/.test(ohl.text) && !tabOf(await state(), '/bg1'), `new_page is refused in the person's Roar (${ohl.text.slice(0, 80)})`);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  check(!targets.some((t) => t.url.startsWith(site)), 'CDP lists none of the person\'s pages');
  const p1off = await eval1(A, idOf(pl, '/p1'));
  check(p1off.err && /background/.test(p1off.text), `acting on the person's tab is refused (${p1off.text.slice(0, 60)})`);

  // 3. Back to With you: agents may open again.
  await setHeadless(false);
  const a2 = await A.call('new_page', { url: `${site}/a2` });
  check(!a2.err && tabOf(await state(), '/a2'), 'With you again: a2 opens in the person\'s session');
  for (const c of [A, B]) await c.call('notify_user', { title: 'Done', level: 'done' });
  await sleep(500);

  // 4. A session that follows the setting moves when it flips: its pages in the person's Roar close, its next page
  // opens in the hidden Roar, and flipping back brings it home.
  const C = connect(false);
  await C.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'screen-test-move', version: '1' } });
  const oc = await C.call('new_page', { url: `${site}/c1` });
  check(!oc.err && tabOf(await state(), '/c1'), `C opens c1 in the person's session (${oc.err ? oc.text : 'ok'})`);
  const retry = async (url) => { for (let i = 0; i < 6; i++) { const r = await C.call('new_page', { url }); if (!r.err) return r; await sleep(1000); } return null; };
  await setHeadless(true);
  const moved = await retry(`${site}/c2`);
  await sleep(800);
  st = await state();
  check(!tabOf(st, '/c1'), 'after the flip, C\'s page in the person\'s Roar is closed');
  const hl = moved?.text || '';
  check(moved && !tabOf(st, '/c2') && /\/c2\)/.test(hl) && !/\/p1\)/.test(hl), 'C\'s next page opens in the hidden Roar, which has none of the person\'s tabs');
  await setHeadless(false);
  const home = await retry(`${site}/c3`);
  await sleep(500);
  check(home && tabOf(await state(), '/c3') && /\/p1\)/.test(home.text) && !/\/c2\)/.test(home.text), 'flipped back, C\'s next page opens in the person\'s session again');
} catch (e) {
  check(false, `threw: ${e.stack}`);
} finally {
  cleanup();
}
console.log(failed ? `${failed} failure(s)` : 'all passed');
process.exit(failed ? 1 : 0);
