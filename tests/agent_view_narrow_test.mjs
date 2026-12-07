// The agent view (claude.html) on a narrow pane (portrait screen, side by side) and a wide one: the header keeps
// the title on one line with an ellipsis and a tooltip, controls never wrap their labels, drop to icons when narrow
// and stay at least 28 px tall; A+/A− change the terminal's font even when its tmux window is wider than the pane
// (a terminal is attached, so Roar can't resize it), the size persists, and an unattached window is resized to the
// new column count. The session and its screen are faked in the page (window.ask). Headless scratch Roar.
// Usage: node tests/agent_view_narrow_test.mjs <Roar binary> [screenshot dir]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const [bin, shots] = process.argv.slice(2);
if (shots) mkdirSync(shots, { recursive: true });
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-view-narrow-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
const cleanup = () => { try { roar.kill('SIGKILL'); } catch {} rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }

// One session per page, kept open: Emulation overrides end when the session detaches.
async function attach(path) {
  let t;
  for (let i = 0; i < 40 && !t; i++) { t = (await list()).find((x) => x.url.includes(path)); if (!t) await sleep(250); }
  if (!t) throw new Error('no page ' + path);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
  const send = (method, params = {}) => new Promise((ok) => { const i = ++n; waiting.set(i, ok); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (waiting.delete(i)) ok({ error: { message: method + ' timed out' } }); }, 8000); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  return { send, ev, close: () => ws.close() };
}

const TITLE = 'Onyx cheat sheet Amanda entry';
// A Claude Code screen 120 columns wide: what a tmux window sized by an attached terminal sends.
const SCREEN = Array.from({ length: 14 }, (_, i) => `${i % 3 ? '  ' : '⏺ '}line ${i}: ` + 'the agent prints a long line here '.repeat(4)).map((l) => l.slice(0, 120)).join('\n');
// Fakes the session in window.ask (id new-fake, the id the view opened on: following a new-* id to another one
// rewrites the URL, and the scratch Roar's renderer died on that for a session it doesn't know): state gets one live tmux session, claude.ctl answers screen/resize.
const fake = (mode) => `(() => {
  const real = window.__realAsk || (window.__realAsk = window.ask);
  window.__resize = []; window.__mode = ${JSON.stringify(mode)};
  try { localStorage.setItem('agentView:new-fake', 'terminal'); } catch {}
  window.ask = async (m) => {
    if (m.cmd === 'state') {
      const s = await real(m), st = typeof s === 'string' ? JSON.parse(s) : s;
      st.claude = { ...(st.claude || {}), items: [{ id: 'new-fake', project: ${JSON.stringify(TITLE)}, cwd: '/nowhere', live: true, state: 'working', doing: 'Editing the cheat sheet', tool: 'claude', term: { tmux: '%1' } }] };
      return st;
    }
    if (m.cmd === 'claude.ctl') {
      if (m.action === 'screen') return ${JSON.stringify(SCREEN)};
      if (m.action === 'resize') { window.__resize.push(m.text); return window.__mode; }
      return '';
    }
    if (m.cmd === 'claude.commands') return [];
    return real(m);
  };
  return meta().then(() => { lastRaw = ''; return screen(); });
})()`;

const measure = `(() => {
  const r = (el) => el.getBoundingClientRect(), h1 = document.getElementById('name'), lh = parseFloat(getComputedStyle(h1).lineHeight);
  const shown = (el) => el.offsetParent !== null && r(el).width > 0;
  const btns = [...document.querySelectorAll('header button')].filter(shown);
  const lbls = [...document.querySelectorAll('header .tools .lbl')].filter((l) => shown(l.parentElement));
  const tools = r(document.querySelector('.tools')), title = r(document.querySelector('.head-title'));
  return {
    header: r(document.querySelector('header')).height,
    h1Lines: Math.round(r(h1).height / lh), h1Cut: h1.scrollWidth > h1.clientWidth, h1Title: h1.title,
    minBtn: Math.min(...btns.map((b) => r(b).height)), lowBtn: btns.filter((b) => r(b).height < 28).map((b) => b.id || b.textContent || b.getAttribute('aria-label')),
    wrapped: btns.filter((b) => r(b).height > 40).map((b) => b.id || b.textContent),
    icons: lbls.length > 0 && lbls.every((l) => r(l).width <= 1),
    labels: lbls.length > 0 && lbls.every((l) => r(l).width > 1),
    oneRow: Math.abs(tools.top - title.top) < 12,
    font: parseFloat(getComputedStyle(document.getElementById('screen')).fontSize),
    scale: localStorage.getItem('aiTextScale'),
    resize: window.__resize.slice(),
  };
})()`;

async function click(p, sel) {
  const { x, y } = await p.ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(150);
}
const shot = async (p, name) => {
  if (!shots) return;
  const r = await p.send('Page.captureScreenshot', {});
  if (r.result?.data) writeFileSync(join(shots, name + '.png'), Buffer.from(r.result.data, 'base64'));
  else console.log('screenshot failed: ' + JSON.stringify(r.error || r).slice(0, 200));
};

try {
  const side = await attach('sidebar.html');
  for (let i = 0; i < 40 && !(await side.ev(`typeof ask === 'function'`)); i++) await sleep(250);
  await side.ev(`void ask({cmd:'open',text:'roar://ui/claude.html?id=new-fake&cwd=/nowhere',newTab:true})`);
  await sleep(1200);
  const p = await attach('claude.html');

  for (const width of [520, 1100]) {
    await p.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 2, mobile: false });
    await p.ev(`(localStorage.setItem('aiTextScale', '1'), roarZoom(0))`);  // Start from 100%.
    await p.ev(fake('attached'));
    await sleep(500);
    const a = await p.ev(measure);
    await shot(p, `agent-view-${width}-before`);
    check(a.h1Lines === 1 && a.h1Title === TITLE, `${width}px: title on one line, full title in its tooltip (${a.h1Lines} line, cut ${a.h1Cut})`);
    // A longer name than fits: cut with an ellipsis, still one line (meta() puts the real one back).
    const cut = await p.ev(`(() => { const h = document.getElementById('name'); h.textContent = 'A much longer session name that cannot fit in this header at all, ' + h.title; const r = { cut: h.scrollWidth > h.clientWidth, lines: Math.round(h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)), ell: getComputedStyle(h).textOverflow }; h.textContent = h.title; return r; })()`);
    check(cut.cut && cut.lines === 1 && cut.ell === 'ellipsis', `${width}px: a title too long for the row ends in an ellipsis on one line`);
    check(a.header < (width < 700 ? 110 : 70), `${width}px: header is ${width < 700 ? 'two rows at most' : 'one row'} (${Math.round(a.header)} px)`);
    check(!a.lowBtn.length && !a.wrapped.length, `${width}px: every control at least 28 px tall, no label wraps (min ${a.minBtn}, low ${a.lowBtn}, wrapped ${a.wrapped})`);
    check(width < 700 ? a.icons : a.labels && a.oneRow, `${width}px: ${width < 700 ? 'buttons are icons' : 'buttons keep their labels on the title row'}`);

    // A+ twice, on a 120-column screen Roar can't resize.
    await click(p, '.text-size [data-z="1"]');
    const b1 = await p.ev(measure);
    await click(p, '.text-size [data-z="1"]');
    await sleep(500);
    const b = await p.ev(measure);
    await shot(p, `agent-view-${width}-after-aplus2`);
    check(b1.font > a.font && b.font > b1.font, `${width}px: A+ grows the terminal font each press (${a.font} → ${b1.font} → ${b.font} px)`);
    check(b.scale === '1.2', `${width}px: the size is saved (${b.scale})`);
    await click(p, '.text-size [data-z="-1"]');
    const c = await p.ev(measure);
    check(c.font < b.font, `${width}px: A− shrinks it again (${b.font} → ${c.font} px)`);
  }

  // Not attached: A+ resizes the tmux window to fewer columns, and the font follows the size chosen.
  await p.send('Emulation.setDeviceMetricsOverride', { width: 520, height: 900, deviceScaleFactor: 2, mobile: false });
  await p.ev(`(localStorage.setItem('aiTextScale', '1'), roarZoom(0))`);
  await p.ev(fake('ok'));
  await p.ev(`(sentSize = '', sizePane())`);  // The size was already sent in attached mode.
  await sleep(600);
  const r0 = (await p.ev(measure)).resize.at(-1);
  await click(p, '.text-size [data-z="1"]');
  await click(p, '.text-size [data-z="1"]');
  await sleep(500);
  const r1 = (await p.ev(measure)).resize.at(-1);
  const cols = (s) => +(s || '0x').split('x')[0];
  check(cols(r0) > 0 && cols(r1) < cols(r0), `A+ asks tmux for fewer columns (${r0} → ${r1})`);

  // Persists: a fresh view opens at the saved size.
  await p.send('Page.reload', {});
  await sleep(1500);
  const p2 = await attach('claude.html');
  await p2.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 2, mobile: false });
  await p2.ev(fake('attached'));
  await sleep(500);
  const d = await p2.ev(measure);
  check(d.scale === '1.2' && Math.abs(await p2.ev('termPx') - 15) < 0.01, `a reopened view keeps 120% (${d.scale}, ${d.font} px)`);
  p.close(); p2.close(); side.close();
} catch (e) { check(false, 'test run: ' + e.message); } finally { cleanup(); }
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
