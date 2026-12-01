// Every roar-mcp call (platform::RoarMcp -> RunTool) used to leak two pipe fds on Mac: the NSTask was never
// released, so its pipes' read ends stayed open. An agent's open view polls claude-ctl about once a second, so after
// a few hours Roar reached Chromium's 8192-fd limit and the next renderer launch (a ⌘R reload that warmed a spare
// renderer) aborted in SeatbeltExecClient ("pipe failed"). This runs a headless scratch Roar under a low fd limit,
// makes many roar-mcp calls and checks Roar's pipe count stays flat (1.43.4: 16 -> 496), then opens tabs and storms
// ⌘R on one, the crash's path: Roar must stay up and serve the reloads. Whether the old build dies there depends on
// how full its fd table is at that moment, so the pipe count is the check that always catches the leak.
// Usage: node tests/runtool_fd_leak_test.mjs <Roar binary>
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
if (!bin) { console.error('usage: node tests/runtool_fd_leak_test.mjs <Roar binary>'); process.exit(2); }
const CALLS = 250;       // 500 leaked fds before the fix
const FD_LIMIT = 640;    // a scratch Roar idles near 200 fds, so the old build reaches the limit here
// Real path: Roar matches CDP targets to spaces by profile path, and macOS's tmpdir is a symlink.
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-fd-leak-')));
cdpAuth(data);
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const port = String(await freePort());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

let hits = 0;
const site = createServer((req, res) => { hits++; res.setHeader('content-type', 'text/html'); res.end(`<title>fd ${hits}</title><p>${req.url}`); });
const sitePort = await new Promise((ok) => site.listen(0, '127.0.0.1', () => ok(site.address().port)));

const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const alive = (p) => p.exitCode === null && p.signalCode === null;
// Roar's own pipes (not its helpers'): the leak showed as pipes whose write end was gone.
const pipes = (pid) => { try { return execFileSync('lsof', ['-n', '-P', '-p', String(pid)]).toString().split('\n').filter((l) => /\sPIPE\s/.test(l)).length; } catch { return -1; } };

async function session(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0;
  const waits = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waits.get(d.id)?.(d); };
  const send = (method, params = {}, ms = 30000) => new Promise((ok) => {
    const id = ++n; waits.set(id, ok);
    setTimeout(() => ok({ error: { message: `no answer to ${method}` } }), ms);
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => ws.close() };
}

// The low limit is set as the hard one, so Chromium's IncreaseFdLimitTo(8192) cannot lift it.
const roar = spawn('/bin/sh', ['-c', `ulimit -Sn ${FD_LIMIT} && ulimit -Hn ${FD_LIMIT} && exec "$0" "$@"`, bin, '--headless=new', '--noerrdialogs'],
  { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
let ui;
try {
  let t;
  for (let i = 0; i < 60 && !t; i++) { try { t = (await list()).find((x) => x.url.includes('sidebar.html')); } catch {} if (!t) await sleep(500); }
  check(!!t, 'scratch Roar starts under the low fd limit');
  if (!t) throw new Error('no sidebar target');
  ui = await session(t.webSocketDebuggerUrl);
  const evalUi = async (expr) => (await ui.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, 60000)).result?.result?.value;
  for (let i = 0; i < 40 && (await evalUi(`typeof ask`)) !== 'function'; i++) await sleep(250);

  // Warm up: the first roar-mcp call and tab bring their own long-lived fds.
  const tools = await evalUi(`ask({cmd:'claude.ctl',action:'tools'}).then(String)`);
  check(typeof tools === 'string' && tools.trim().length > 0 && !tools.startsWith('error:'), `roar-mcp output still reaches the sidebar (${String(tools).slice(0, 60).replace(/\s+/g, ' ')})`);
  await sleep(1000);
  const before = pipes(roar.pid);
  for (let done = 0; done < CALLS && alive(roar); done += 10)
    await evalUi(`Promise.all(Array.from({length:10},()=>ask({cmd:'claude.ctl',action:'tools'}).then(String,String))).then(a=>a.length)`);
  await sleep(1000);
  const after = pipes(roar.pid);
  check(alive(roar), `Roar survives ${CALLS} roar-mcp calls`);
  check(before > 0 && after - before < 20, `Roar's pipe count stays flat over ${CALLS} roar-mcp calls (${before} -> ${after})`);

  // New tabs each need a renderer, and each launch needs a pipe: with the leak there is none left.
  const base = `http://127.0.0.1:${sitePort}`;
  for (let i = 0; i < 4 && alive(roar); i++) await evalUi(`ask({cmd:'run',id:'open:${base}/tab${i}'}).then(()=>1,()=>0)`);
  let page;
  for (let i = 0; i < 40 && alive(roar) && !page; i++) { try { page = (await list()).find((x) => x.type === 'page' && x.url === `${base}/tab3`); } catch {} if (!page) await sleep(250); }
  check(alive(roar) && !!page, 'new tabs open after the calls');
  if (page) {
    const p = await session(page.webSocketDebuggerUrl);
    const start = hits;
    // ⌘R the way a person types it: OnPreKeyEvent needs nativeVirtualKeyCode (kVK_ANSI_R = 15).
    const key = { modifiers: 4, windowsVirtualKeyCode: 82, nativeVirtualKeyCode: 15, key: 'r', code: 'KeyR' };
    for (let i = 0; i < 12 && alive(roar); i++) {
      await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
      await p.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      await sleep(150);
    }
    for (let i = 0; i < 20 && hits - start < 6; i++) await sleep(250);
    p.close();
    check(alive(roar), 'Roar survives a ⌘R storm');
    check(hits - start >= 6, `⌘R reloads reach the page (${hits - start} reloads served)`);
  }
} catch (e) { check(false, String(e?.stack || e)); } finally {
  try { ui?.close(); } catch {}
  try { roar.kill('SIGKILL'); } catch {}
  site.close();
  await sleep(500);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
