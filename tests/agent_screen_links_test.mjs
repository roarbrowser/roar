// The agent view's terminal mirror (claude.html ansiHtml, fed by tmux capture-pane -e) shows only the text of
// OSC 8 hyperlinks. Claude Code wraps URLs in them and tmux ends them with ST (ESC \), which the mirror used to
// print as "^[]8;id=…;URL^[\URL^[]8;;^[\". Headless scratch Roar.
// Usage: node tests/agent_screen_links_test.mjs <Roar binary>
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const bin = process.argv[2];
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-screen-links-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
const cleanup = () => { try { roar.kill('SIGKILL'); } catch {} rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }

async function ev(path, expression) {
  let t;
  for (let i = 0; i < 40 && !t; i++) { t = (await list()).find((x) => x.url.includes(path)); if (!t) await sleep(250); }
  if (!t) throw new Error('no page ' + path);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const r = await new Promise((ok) => { ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); });
  ws.close();
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
}

// ansiHtml's output, as { html, text } (text = what the page shows).
const render = (raw) => ev('claude.html', `(() => { const h = ansiHtml(${JSON.stringify(raw)}); const d = document.createElement('div'); d.innerHTML = h; return { html: h, text: d.textContent }; })()`);
const ESC = '\x1b', ST = '\x1b\\', BEL = '\x07';
const clean = (r) => !r.text.includes(ESC) && !r.text.includes(']8;') && !r.html.includes(ESC);

try {
  await sleep(1500);
  await ev('sidebar.html', `void ask({cmd:'open',text:'roar://ui/claude.html?id=new-links-test&cwd=/nowhere',newTab:true})`);
  await sleep(800);

  const url = 'https://github.com/roarbrowser/roar/releases/tag/v1.43.6';
  let r = await render(`out: ${ESC}]8;id=13jynpg;${url}${ST}${url}${ESC}]8;;${ST}. done`);
  check(clean(r) && r.text === `out: ${url}. done`, `OSC 8 ended by ST shows only its text (${JSON.stringify(r.text)})`);

  r = await render(`out: ${ESC}]8;;${url}${BEL}${url}${ESC}]8;;${BEL}. done`);
  check(clean(r) && r.text === `out: ${url}. done`, `OSC 8 ended by BEL shows only its text (${JSON.stringify(r.text)})`);

  r = await render(`${ESC}[1m${ESC}]8;;https://x.test/${ST}link${ESC}]8;;${ST}${ESC}[0m after`);
  check(clean(r) && r.text === 'link after' && /font-weight:700/.test(r.html), `a link inside bold text keeps the bold (${JSON.stringify(r.text)})`);

  r = await render(`${ESC}[31mred${ESC}[0m plain`);
  check(r.text === 'red plain' && /<span style="color:/.test(r.html), `SGR colors still become spans (${JSON.stringify(r.text)})`);
} catch (e) { check(false, 'test run: ' + e.message); } finally { cleanup(); }
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
