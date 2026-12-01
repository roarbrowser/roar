// AI sidebar chat rows: only chats open in a tab are listed (closing one takes its row away, closed ones wait behind
// "Show closed"), each row has one button (Close when open, Delete when closed), a chat opened from a Hermit row shows
// only through its live Hermit row (never under Ask, and a done one is a plain tab), and the session view's terminal
// color tints Chat view.
// Starts a headless scratch Roar. Usage: node tests/sidebar_ai_chats_test.mjs <Roar binary> [screenshot dir]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const [bin, shots] = process.argv.slice(2);
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-aichats-')));
cdpAuth(data);
const free = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const port = await free();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

let roar;
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
async function cdp(match, method, params) {
  const t = (await list()).find(match);
  if (!t) return undefined;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await new Promise((ok) => { setTimeout(() => ok({}), 8000); ws.onmessage = (e) => ok(JSON.parse(e.data)); ws.send(JSON.stringify({ id: 1, method, params })); });
  ws.close();
  return r.result;
}
const inPage = async (match, expr) => (await cdp(match, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }))?.result?.value;
const sidebar = (expr) => inPage((x) => x.url.includes('sidebar.html'), expr);
const shot = async (name, match = (x) => x.url.includes('sidebar.html')) => {
  if (!shots) return;
  const r = await cdp(match, 'Page.captureScreenshot', {});
  if (r?.data) writeFileSync(join(shots, name + '.png'), Buffer.from(r.data, 'base64'));
};
const waitFor = async (f, n = 40) => { for (let i = 0; i < n; i++) { const v = await f(); if (v) return v; await sleep(250); } };
const tabs = async () => (await sidebar(`ask({cmd:'state'})`))?.tabs || [];
const rerender = () => sidebar(`ask({cmd:'state'}).then((s) => (roar.render(typeof s === 'string' ? JSON.parse(s) : s), true))`);
// A row's buttons and the heading it sits under.
const rowInfo = (sel) => sidebar(`(() => {
  const r = document.querySelector(${JSON.stringify(sel)}); if (!r) return null;
  let h = r.previousElementSibling; while (h && !h.classList.contains('cl-sub')) h = h.previousElementSibling;
  return { under: h?.textContent || '', acts: [...r.querySelectorAll('.cl-acts button')].map((b) => b.dataset.chatclose ? 'close' : b.dataset.chatdel ? 'delete' : 'other') };
})()`);
const cleanup = () => { try { roar.kill('SIGKILL'); } catch {} rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
try {
  roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data }, stdio: 'ignore' });
  await waitFor(async () => { try { return (await list()).some((x) => x.url.includes('sidebar.html')); } catch { return false; } }, 120);
  await waitFor(() => sidebar(`typeof ask === 'function' && typeof roar === 'object'`));
  const now = Date.now();
  const msg = (t) => [{ role: 'user', text: t }, { role: 'assistant', text: 'ok' }];
  const chats = [
    { id: 'c_ask1', title: 'First ask', created: now - 3e5, updated: now - 3e5, model: 'x|default', brandName: 'Claude', messages: msg('one') },
    { id: 'c_ask2', title: 'Second ask', created: now - 2e5, updated: now - 2e5, model: 'x|default', brandName: 'Claude', messages: msg('two') },
    { id: 'hermit-ses_test1', title: 'From the Hermit app', created: now - 1e5, updated: now - 1e5, model: 'p|default', brand: 'opencode', brandName: 'Hermit', oc: { provider: 'p', session: 'ses_test1', attached: true }, messages: msg('three') },
  ];
  await sidebar(`ask({cmd:'chat.history', data: ${JSON.stringify(JSON.stringify(chats))}}).then(() => true)`);
  await rerender();

  // No chat open: no chat rows, a Show closed button for all three.
  const none = await waitFor(() => sidebar(`(() => { const b = document.querySelector('[data-clshowclosed]'); return b && !document.querySelector('[data-chatid]') && b.textContent; })()`));
  check(none === 'Show 2 closed chats', 'closed chats are not listed, only "Show 2 closed chats" (the Hermit one never): ' + none);

  // An open chat lists under Ask with one button: Close.
  await sidebar(`ask({cmd:'open', text:'roar://ui/chat.html#c_ask1', newTab:true})`);
  const open1 = await waitFor(() => rowInfo('[data-chatid="c_ask1"]'));
  check(open1 && open1.acts.join() === 'close', 'an open chat has one button, Close: ' + JSON.stringify(open1));
  check(!!(await sidebar(`document.querySelector('[data-clshowclosed]')?.textContent === 'Show 1 closed chat'`)), 'the closed count drops to 1');
  await shot('ai-chat-open');

  // Closing it removes its tab and its row.
  const t1 = (await tabs()).find((t) => t.url === 'roar://ui/chat.html#c_ask1');
  await sidebar(`document.querySelector('[data-chatclose="${t1?.id}"]').click(), true`);
  const gone = await waitFor(async () => !(await sidebar(`!!document.querySelector('[data-chatid="c_ask1"]')`)) && !(await tabs()).some((t) => t.id === t1?.id));
  check(!!gone, 'closing a chat removes it from the AI sidebar');

  // A done Hermit task (its chat open, no live row): not in AI at all, its tab lists under Tabs.
  await sidebar(`ask({cmd:'open', text:'roar://ui/chat.html#hermit-ses_test1', newTab:true})`);
  const ht = await waitFor(async () => (await tabs()).find((t) => t.url === 'roar://ui/chat.html#hermit-ses_test1'));
  const done = await waitFor(() => sidebar(`(() => { const inTabs = [...document.querySelectorAll('.row[data-id="${ht?.id}"]')].some((x) => !x.closest('#cl'));
    return inTabs && { inAi: !!document.querySelector('#cl [data-chatid="hermit-ses_test1"], #cl [data-chattab="${ht?.id}"]') || /From the Hermit app/.test(document.getElementById('cl').textContent), n: document.getElementById('cl-n').textContent }; })()`));
  check(done && !done.inAi && done.n === '', 'a done Hermit chat is not in AI and its tab lists under Tabs: ' + JSON.stringify(done));
  await shot('ai-hermit-done');

  // While Hermit works on it, its live row under Hermit stands for it: one row, counted once, its tab out of Tabs.
  const live = await sidebar(`ask({cmd:'state'}).then((s) => { s = typeof s === 'string' ? JSON.parse(s) : s;
    s.claude = { ...(s.claude || {}), items: [...(s.claude?.items || []), { id: 'hermit-ses_test1', tool: 'hermit', remote: true, project: 'From the Hermit app', state: 'working', doing: 'Live · hermit · Shell', url: 'roar://ui/chat.html#hermit=ses_test1', started: ${now}, updated: ${now}, order: 0 }] };
    roar.render(s);
    const r = document.querySelector('[data-clid="hermit-ses_test1"]');
    let h = r?.previousElementSibling; while (h && !h.classList.contains('cl-sub')) h = h.previousElementSibling;
    return { rows: document.querySelectorAll('[data-clid="hermit-ses_test1"]').length, chats: document.querySelectorAll('[data-chatid="hermit-ses_test1"]').length, under: h?.textContent, n: document.getElementById('cl-n').textContent,
      inTabs: [...document.querySelectorAll('.row[data-id="${ht?.id}"]')].some((x) => !x.closest('#cl')) };
  })`);
  check(live && live.rows === 1 && live.chats === 0 && live.under === 'Hermit' && live.n === '1' && !live.inTabs, 'a live Hermit task is one row under Hermit, counted once, not in Tabs: ' + JSON.stringify(live));
  await shot('ai-hermit-live');
  await rerender();

  // Show closed lists the closed Ask chats, each with one button: Delete.
  await sidebar(`document.querySelector('[data-clshowclosed]').click(), true`);
  const c2 = await waitFor(() => rowInfo('[data-chatid="c_ask2"]'));
  const c1 = await rowInfo('[data-chatid="c_ask1"]');
  check(c2 && c2.acts.join() === 'delete' && c1 && c1.acts.join() === 'delete', 'closed chats shown have one button, Delete: ' + JSON.stringify([c1, c2]));
  check(!(await sidebar(`[...document.querySelectorAll('#cl .row')].some((r) => r.querySelectorAll('.cl-acts [data-chatclose], .cl-acts [data-chatdel]').length > 1)`)), 'no chat row has two X buttons');
  await shot('ai-closed-shown');
  await sidebar(`document.querySelector('[data-clshowclosed]').click(), true`);
  check(!!(await waitFor(() => sidebar(`!document.querySelector('[data-chatid="c_ask2"]')`))), 'Done showing hides the closed chats again');

  // The session view: its terminal color tints the conversation in Chat view too, not only the terminal.
  await sidebar(`ask({cmd:'open', text:'roar://ui/claude.html?id=none', newTab:true})`);
  const isView = (x) => x.url.includes('claude.html');
  await waitFor(async () => (await list()).some(isView));
  await waitFor(() => inPage(isView, `typeof meta === 'function'`));
  const bg = await inPage(isView, `(() => {
    const b = document.body, c = document.getElementById('chat'); c.hidden = false;
    b.classList.add('chat-mode'); b.style.setProperty('--cl-term', '#2f7cf6');
    const plain = getComputedStyle(c).backgroundColor;
    b.classList.add('tint-t');
    return { plain, tinted: getComputedStyle(c).backgroundColor };
  })()`);
  check(bg && bg.plain !== bg.tinted && /rgb/.test(bg.tinted), 'the terminal color tints Chat view: ' + JSON.stringify(bg));
  await shot('session-chat-tint', isView);
  sidebar(`ask({cmd:'run',id:'quit'})`).catch(() => {});
} finally {
  cleanup();
}
process.exit(failed ? 1 : 0);
