// Fill codes from Mail's Gmail source: a code field in a headless scratch Roar gets the offer from a stub Gmail feed
// (ROAR_GMAIL_FEED_URL), and a feed with only old mail gets none. Usage: node tests/gmail_codes_test.mjs <Roar binary>
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-gmailcodes-')));
cdpAuth(data);
const free = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const port = await free();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
let age = 30;  // Seconds since the stub's code mail arrived.
const web = createServer((q, r) => {
  if (q.url.startsWith('/feed')) {
    const issued = new Date(Date.now() - age * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
    return r.end(`<?xml version="1.0"?><feed xmlns="http://purl.org/atom/ns#"><title>Gmail - Inbox for me@example.com</title><fullcount>1</fullcount>
<entry><title>Sign in to Acme</title><summary>Your verification code is 482913.</summary><issued>${issued}</issued></entry></feed>`);
  }
  r.end('<!doctype html><title>code</title><input id="c" autocomplete="one-time-code"><input id="o">');
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], {
  env: { ...process.env, ROAR_UI_CDP: '1', ROAR_VIEW_TEST: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_GMAIL_FEED_URL: `${base}/feed` }, stdio: ['ignore', 'ignore', 'pipe'] });
roar.stderr.on('data', (b) => { for (const m of String(b).matchAll(/^otp: (.*)$/gm)) console.log(`     stderr: ${m[1]}`); });
const connect = (url) => new Promise((ok) => {
  const ws = new WebSocket(url); let id = 0; const pend = {};
  ws.onmessage = (m) => { const d = JSON.parse(m.data); pend[d.id]?.(d); };
  ws.onopen = () => ok({ ws, call: (method, params = {}) => new Promise((r) => { pend[++id] = r; ws.send(JSON.stringify({ id, method, params })); }) });
});
const evalIn = async (match, expr) => {
  const t = (await list()).find((x) => x.type === 'page' && x.url.includes(match));
  const { ws, call } = await connect(t.webSocketDebuggerUrl);
  await call('Emulation.setFocusEmulationEnabled', { enabled: true });
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  ws.close();
  return r.result?.result?.value;
};
// The offer is a fixed div otp-fill.js appends to <html> under the focused field. One focus asks the
// controller once, and its Gmail fetch chain (two feed reads, then a re-ask) can fail outright under the
// weekly suite's load; the controller re-fetches only after a 5 s guard and only on a new ask. So ask
// again at ~4 s and ~8 s while nothing has shown (a failed chain gets a retry, and a page that injected
// late gets a focus); re-focusing after the offer is up would hide it, so never once it has shown.
// The first check gets 48 polls (12 s), the "no offer" check keeps 12: it only sees the div stay away.
const offered = async (tries = 12) => {
  const focus = () => evalIn(base, `document.getElementById('o').focus(); document.getElementById('c').focus(); 1`);
  await focus();
  for (let i = 0; i < tries; i++) {
    await sleep(250);
    if (await evalIn(base, `[...document.documentElement.children].some((e) => e.tagName === 'DIV' && e.style.position === 'fixed')`)) return true;
    if (i === 16 || i === 32) await focus();
  }
  return false;
};
try {
  for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }
  // The offer script is injected per navigation while mailCodes is on, and settings.set answers before
  // the controller's state has it: opening the page right away could load before the setting landed and
  // nothing would ever offer (2026-12-17, flaked in the suite and in 2 of 3 idle runs). Wait for the
  // state, then open, then say plainly whether the script is there.
  // The sidebar's ask bridge is not up the moment sidebar.html is listed: a settings.set sent then is
  // dropped and nothing ever offers (2026-12-17: whole suite runs saw codes=0/0 at every load end).
  // Send it until the controller's own state says it landed.
  for (let i = 0; i < 40; i++) {
    await evalIn('sidebar.html', `ask({cmd:'settings.set', settings:{mailCodes:true}})`);
    if ((await evalIn('sidebar.html', 'ask({cmd:"state"})'))?.settings?.mailCodes) break;
    await sleep(250);
  }
  await evalIn('sidebar.html', `ask({cmd:'run', id:'open:${base}/page'})`);
  for (let i = 0; i < 40 && !(await list()).some((x) => x.url.startsWith(base)); i++) await sleep(250);
  // The offer script arrives at load end, and that can race the page being listed (2026-12-17: half the
  // idle runs and the whole weekly suite saw no script at all). Poll for it; while it is still missing,
  // reload the page so a fresh navigation runs the injection once more, up to three times.
  let injected = false;
  for (let attempt = 0; attempt < 3 && !injected; attempt++) {
    for (let i = 0; i < 24 && !injected; i++) { injected = await evalIn(base, `typeof window.__roarOtp === 'function'`); if (!injected) await sleep(250); }
    if (!injected) { await evalIn(base, 'location.reload(); 1'); await sleep(1000); }
  }
  check(injected, 'the code offer script is injected');
  if (!injected) console.log(`     diag: ${await evalIn(base, `[location.href, document.readyState, !!document.getElementById('c')].join(' | ')`)}`);
  check(await offered(48), 'code field gets the Gmail code offer');
  age = 3600;
  await evalIn(base, `location.reload(); 1`);
  await sleep(2000);
  check(!(await offered()), 'no offer when the only code mail is an hour old');
} catch (e) { check(false, String(e)); }
try { roar.kill('SIGKILL'); } catch {}
web.close(); await sleep(500); rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
