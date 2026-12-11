// What a closed tab, a rebuilt menu and a removed space must give back. Each of these stayed for the whole run:
//  - the submenus of the Bookmarks and Extensions menus, a full set per rebuild;
//  - the ‹ › panel of every tab that was in split view;
//  - the agent frame of every tab an agent worked in, and through its observers the tab's window;
//  - a chat tab's search links;
//  - a removed space's profile: its context, every extension's renderer and some 125 open files.
// The native objects are counted by Roar itself (ROAR_LEAK_TEST, the test.leaks command): Chromium's allocator
// hides them from heap(1). Headless scratch Roar, driven over CDP.
// Usage: node tests/leaks_test.mjs <Roar.app>
import { execFileSync, execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const app = resolve(process.argv[2]);
const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-leaks-')));
cdpAuth(data);
const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const web = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<title>${req.url.slice(1)}</title><h1>${req.url.slice(1)}</h1>`); }).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const base = `http://127.0.0.1:${web.address().port}`;

const roar = spawn(join(app, 'Contents/MacOS/Roar'), ['--headless=new', '--noerrdialogs'],
  { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_LEAK_TEST: '1', ROAR_UNLOAD_HIDDEN_MINUTES: '0' }, stdio: 'ignore' });
const list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
for (let i = 0; i < 60; i++) { try { if ((await list()).some((x) => x.url.includes('sidebar.html'))) break; } catch {} await sleep(500); }
const ask = async (payload, page = 'sidebar.html') => {
  const ws = new WebSocket((await list()).find((x) => x.url.includes(page)).webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  const r = await Promise.race([new Promise((ok) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) ok(m); }; ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `ask(${JSON.stringify(payload)})`, returnByValue: true, awaitPromise: true } })); }), sleep(15000).then(() => ({}))]);
  ws.close();
  const v = r.result?.result?.value;
  return typeof v === 'string' && v.startsWith('{') ? JSON.parse(v) : v;
};
const state = () => ask({ cmd: 'state' });
const open = async (name) => { await ask({ cmd: 'open', text: `${base}/${name}`, newTab: true }); for (let i = 0; i < 60; i++) { const t = (await state()).tabs.find((x) => x.url === `${base}/${name}`); if (t) return t; await sleep(150); } throw new Error(`no tab for ${name}`); };
// Roar's own counts; objects is "kind=n ..." of the watched native objects still alive.
const leaks = async (extra = {}) => { const r = await ask({ cmd: 'test.leaks', ...extra }); const objects = Object.fromEntries(String(r?.objects || '').trim().split(' ').filter(Boolean).map((p) => p.split('=')).map(([k, n]) => [k, +n])); return { ...r, objects }; };
// A ghost tab, opened the way ⇧⌘N does: through the new-tab bar.
const openGhost = async (name) => { await ask({ cmd: 'run', id: 'newGhostTab' }); for (let i = 0; i < 40 && !(await list()).some((x) => x.url.includes('command.html')); i++) await sleep(150); await sleep(400); await ask({ cmd: 'open', text: `${base}/${name}`, newTab: true }, 'command.html'); for (let i = 0; i < 60; i++) { const t = (await state()).tabs.find((x) => x.url === `${base}/${name}`); if (t) return t; await sleep(150); } };
const alive = async (kind) => (await leaks()).objects[kind] || 0;
// Counted once things have settled: windows and profiles go a moment after what closed them.
const settled = async (read, want, ms = 20000) => { let v; for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) { v = await read(); if (v <= want) break; } return v; };
const kids = () => execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command=']).toString().split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter((m) => m && +m[2] === roar.pid);
const renderers = () => kids().filter((m) => /--type=renderer|Helper \(Renderer\)/.test(m[3])).length;
const files = () => { try { return +execSync(`lsof -p ${roar.pid} 2>/dev/null | wc -l`).toString().trim(); } catch { return -1; } };

try {
  await sleep(1500);
  await ask({ cmd: 'settings.set', settings: { onboarded: true } });
  await sleep(1500);
  if ((await leaks()).objects === undefined || (await ask({ cmd: 'test.leaks' })) === undefined) throw new Error('no test.leaks command in this build');
  await open('home');

  // Menus: a rebuild lets go of the submenus of the one before.
  const folders = Array.from({ length: 6 }, (_, f) => ({ title: `Folder ${f}`, children: [{ title: `Page ${f}`, url: `https://example.com/${f}` }] }));
  await ask({ cmd: 'library.set', bookmarks: folders, readLater: [{ title: 'Later', url: 'https://example.com/later' }] });
  await leaks({ menus: 1 });
  await sleep(500);
  const one = await alive('submenu');
  check(one >= 7, `test setup: one rebuild of the menus makes submenus (${one})`);
  await leaks({ menus: 10 });
  const many = await settled(() => alive('submenu'), one, 5000);
  check(many <= one, `ten more rebuilds leave one set of submenus (${many}, one set is ${one}; ${one * 11} before)`);

  // Split view: both panes get a ‹ › panel, which goes with its tab's window.
  const navs = await alive('paneNav');
  for (let i = 0; i < 5; i++) {
    const a = await open(`left${i}`), b = await open(`right${i}`);
    await ask({ cmd: 'tab.split', id: b.id, with: a.id, stacked: false });
    await sleep(600);
    if (i === 0) check((await alive('paneNav')) > navs, 'test setup: split view makes pane panels');
    await ask({ cmd: 'tab.close', id: b.id });
    await ask({ cmd: 'tab.close', id: a.id });
    await sleep(300);
  }
  const navsAfter = await settled(() => alive('paneNav'), navs);
  check(navsAfter <= navs, `five closed split pairs leave no pane panels (${navsAfter - navs} left; 10 before)`);

  // The agent frame and the tab window its observers held.
  const before = (await leaks()).objects;
  for (let i = 0; i < 5; i++) {
    const t = await open(`agent${i}`);
    await sleep(400);
    await leaks({ frame: t.id });
    await sleep(300);
    if (i === 0) check(((await leaks()).objects.agentFrame || 0) > (before.agentFrame || 0), 'test setup: the tab got an agent frame');
    await ask({ cmd: 'tab.close', id: t.id });
    await sleep(300);
  }
  const frames = await settled(() => alive('agentFrame'), before.agentFrame || 0);
  check(frames <= (before.agentFrame || 0), `five closed agent tabs leave no agent frames (${frames - (before.agentFrame || 0)} left; 5 before)`);
  const wins = await settled(() => alive('agentFrameTab'), before.agentFrameTab || 0);
  check(wins <= (before.agentFrameTab || 0), `and none of their tab windows (${wins - (before.agentFrameTab || 0)} left; 5 before)`);

  // A chat tab's search links go with its page.
  const chat = await open('chat');
  await sleep(400);
  const withLinks = (await leaks({ links: chat.id })).chatLinks;
  check(withLinks === 1, `test setup: the tab holds search links (${withLinks})`);
  await ask({ cmd: 'tab.close', id: chat.id });
  const links = await settled(async () => (await leaks()).chatLinks, 0);
  check(links === 0, `a closed chat tab leaves no search links (${links})`);

  // A removed space: its profile unloads, with its extensions' renderers and open files.
  await sleep(2000);
  const start = { contexts: (await leaks()).contexts, renderers: renderers(), files: files() };
  for (let i = 0; i < 3; i++) {
    await ask({ cmd: 'space.add', name: `Gone ${i}` });
    await sleep(1200);
    const id = (await state()).spaces.find((s) => s.name === `Gone ${i}`).id;
    await open(`space${i}`);
    await sleep(800);
    if (i === 0) check((await leaks()).contexts > start.contexts, 'test setup: the new space has its own profile');
    await ask({ cmd: 'space.remove', id });
    await sleep(800);
  }
  const contexts = await settled(async () => (await leaks()).contexts, start.contexts);
  check(contexts <= start.contexts, `three removed spaces leave no profile contexts (${contexts - start.contexts} left; 3 before)`);
  const procs = await settled(async () => renderers(), start.renderers + 1, 30000);
  check(procs <= start.renderers + 1, `nor their renderer processes (${start.renderers} before the spaces, ${procs} after; three more a space before)`);
  const open_files = await settled(async () => files(), start.files + 40, 10000);
  check(open_files <= start.files + 40, `nor their open files (${start.files} before the spaces, ${open_files} after; about 125 more a space before)`);

  // Removed before its profile has loaded, and removed while a ghost session started from it still runs.
  await ask({ cmd: 'space.add', name: 'Quick' });
  const quick = (await state()).spaces.find((s) => s.name === 'Quick').id;
  await ask({ cmd: 'space.remove', id: quick });
  await ask({ cmd: 'space.add', name: 'Haunted' });
  await sleep(1500);
  const haunted = (await state()).spaces.find((s) => s.name === 'Haunted').id;
  const spook = await openGhost('spook');
  await sleep(2000);
  check(!!spook?.ghost && (await leaks()).contexts > start.contexts + 1, 'test setup: a ghost session runs from the space');
  await ask({ cmd: 'space.remove', id: haunted });
  await sleep(1500);
  for (const t of (await state()).tabs.filter((t) => t.ghost)) await ask({ cmd: 'tab.close', id: t.id });
  const left = await settled(async () => (await leaks()).contexts, start.contexts);
  check(left <= start.contexts, `a space removed at once, and one removed under a ghost session, leave no contexts either (${left - start.contexts} left)`);
  await sleep(3000);
  check(roar.exitCode === null && !!(await state())?.tabs, 'and Roar is still running');

  // Removed and brought straight back, the space works: same id, a page that loads.
  await ask({ cmd: 'space.add', name: 'Back' });
  await sleep(1200);
  const back = (await state()).spaces.find((s) => s.name === 'Back').id;
  await open('kept');
  await sleep(800);
  await ask({ cmd: 'space.remove', id: back });
  await sleep(300);
  const entry = ((await state()).archive || []).find((a) => (a.tabs || []).some((t) => t.url === `${base}/kept`));
  check(!!entry, 'test setup: Recently Closed lists the removed space');
  if (entry) await ask({ cmd: 'archive.restore', index: entry.index });
  let tab;
  for (let i = 0; i < 40 && !tab; i++) { await sleep(500); const s = await state(); tab = s.spaces.some((x) => x.id === back) && s.tabs.find((t) => t.url === `${base}/kept`); }
  check(!!tab, 'a removed space restored from Recently Closed comes back with its tab');
  if (tab) await ask({ cmd: 'tab.activate', id: tab.id });
  let title = '';
  for (let i = 0; i < 40 && title !== 'kept'; i++) { await sleep(500); title = (await state()).tabs.find((t) => t.url === `${base}/kept`)?.title || ''; }
  check(title === 'kept', `and its page loads in the profile made again (title "${title}")`);
} catch (e) { check(false, 'test run: ' + e.message); } finally {
  try { await ask({ cmd: 'run', id: 'quit' }); } catch {}
  await sleep(2500); try { roar.kill('SIGKILL'); } catch {}
  web.close(); try { rmSync(data, { recursive: true, force: true }); } catch {}
}
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
