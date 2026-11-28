// Viewer key passthrough (src/key_passthrough.h) in headless scratch Roars: in a remote screen viewer on a listed
// origin, ⌘Q, ⌘W, ⌘H and ⌘M reach the page and Roar neither quits, closes the tab, hides nor minimizes. On any
// other origin ⌘Q still quits. An empty list turns passthrough off. ⌘W goes through CDP (OnKey); ⌘Q, ⌘H and
// ⌘M are real key presses through the app menu (the ROAR_KEY_TEST hook test.key), since CDP keys never reach it.
// Each press reaches the page exactly once, also with other events queued between the key down and the menu or
// while ⌘Q is held. Taking the keys back (keys.pass off, leaving the site, leaving full screen) makes ⌘Q quit again.
// Usage: node tests/key_passthrough_live_test.mjs <Roar binary>
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// The viewer stand-in logs every key it gets and never calls preventDefault, the worst case. ?ask asks for the
// keys itself (keys.pass); /lock is left to lock the keyboard in full screen, as the real viewer does.
const page = `<!doctype html><title>viewer</title><canvas tabindex=0 width=200 height=100></canvas><script>
window.keys = [];
window.early = window.__roarKeyPassthrough;  // The marker as the page's own first script sees it.
addEventListener('keydown', (e) => keys.push((e.metaKey ? 'Meta+' : '') + e.key.toLowerCase()), true);
if (location.search.includes('ask')) roarQuery({ request: JSON.stringify({ cmd: 'keys.pass', on: true }) });
</script>`;
const srv = createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(page); }).listen(0, '127.0.0.1');
await new Promise((r) => srv.on('listening', r));
const port = srv.address().port;
const origin = `http://127.0.0.1:${port}`;

const NATIVE = { q: 12, w: 13, h: 4, m: 46 };
const cdpKey = async (r, url, k) => {
  const e = { key: k, code: 'Key' + k.toUpperCase(), windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: NATIVE[k], modifiers: 4 };
  await r.cdp.send(url, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...e });
  await r.cdp.send(url, 'Input.dispatchKeyEvent', { type: 'keyUp', ...e });
  await sleep(800);
};
const nativeKey = async (r, k) => { await r.cdp.sidebar(`ask({ cmd: 'test.key', key: '${k}', code: ${NATIVE[k]} })`); await sleep(1500); };
const open = async (r, url) => {
  await r.cdp.sidebar(`ask({ cmd: 'open', text: ${JSON.stringify(url)}, newTab: true })`);
  await until(() => r.cdp.find(url));
  await sleep(1500);
};
const keys = async (r, url) => (await r.cdp.evaluate(url, 'keys')) || [];
const count = async (r, url, k) => (await keys(r, url)).filter((x) => x === 'Meta+' + k).length;
// test.key's own options (platform::PostTestKey): presses, noise, pageFirst, bounce.
const press = async (r, k, opts = {}) => { await r.cdp.sidebar(`ask({ cmd: 'test.key', key: '${k}', code: ${NATIVE[k]}, ...${JSON.stringify(opts)} })`); await sleep(2000); };
// What passthrough did so far: presses the page had first, of those the menu got back, presses the menu sent on;
// then app hidden, window minimized and the menu's own log ("H1": its Hide item took ⌘H).
const stats = async (r) => {
  const [native, matched, forwarded, hidden, minimized, menu] = String(await r.cdp.sidebar(`ask({ cmd: 'test.key', stats: true })`)).split(' ');
  return { native: +native, matched: +matched, forwarded: +forwarded, hidden, minimized, menu };
};
const exited = async (r) => { for (let i = 0; i < 40 && r.proc.exitCode === null && r.proc.signalCode === null; i++) await sleep(250); return r.proc.exitCode !== null || r.proc.signalCode !== null; };
// seed: the list is in state.json before launch, as for a person, so every renderer (Chromium starts a spare one
// early) gets it at launch. Otherwise Roar starts on the default and the list is set afterwards.
const dirs = [];
const start = async (list, seed) => {
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'roar-keys-')));
  dirs.push(data);
  if (seed) writeFileSync(join(data, 'state.json'), JSON.stringify({ settings: { onboarded: true, searchMigrated: true, keyPassthrough: list } }));
  const r = await launch({ bin, data, env: { ROAR_KEY_TEST: '1' } });
  await r.cdp.waitFor('sidebar');
  await sleep(2500);
  const def = await r.cdp.sidebar(`state.settings.keyPassthrough`);
  if (!seed) await r.cdp.sidebar(`ask({ cmd: 'settings.set', settings: { onboarded: true, keyPassthrough: ${JSON.stringify(list)} } })`);
  return { r, def };
};

const runs = [];
try {
  // 1. A listed origin.
  const { r, def: seeded } = await start(origin, true);
  runs.push(r);
  check(seeded === origin, `the saved list loads (${seeded})`);
  const ask = `${origin}/viewer?ask`;
  await open(r, ask);
  check((await r.cdp.evaluate(ask, 'window.__roarKeyPassthrough')) === true, 'a listed page sees window.__roarKeyPassthrough === true');
  check((await r.cdp.evaluate(ask, 'window.early')) === true, 'the marker is there before the page\'s own first script runs');
  await nativeKey(r, 'q');
  check(r.proc.exitCode === null, '⌘Q in a viewer that asked for the keys does not quit Roar');
  check((await keys(r, ask)).includes('Meta+q'), `⌘Q reaches that page (${await keys(r, ask)})`);
  await nativeKey(r, 'h');
  await nativeKey(r, 'm');
  const hm = await keys(r, ask);
  check(r.proc.exitCode === null && hm.includes('Meta+h') && hm.includes('Meta+m'), `⌘H and ⌘M reach the page instead of hiding or minimizing (${hm})`);

  // Exactly once per press. A scratch Roar's menu sees every press first unless pageFirst hands it to the window;
  // bounce then sends the same NSEvent back to the app, as Chromium does with one the page left unhandled, after a
  // mouse move and a modifier change (noise) are dequeued, so NSApp.currentEvent is no longer the press.
  let was = await stats(r), n = await count(r, ask, 'q');
  await press(r, 'q', { pageFirst: true, bounce: true, noise: true });
  let now = await stats(r);
  check(r.proc.exitCode === null && (await count(r, ask, 'q')) === n + 1 && now.native === was.native + 1 && now.matched === was.matched + 1 && now.forwarded === was.forwarded,
    `page first, back to the menu after other events: Roar stays, the page gets ⌘Q once (${JSON.stringify(now)})`);
  was = now; n = await count(r, ask, 'q');
  await press(r, 'q', { pageFirst: true, bounce: true, noise: true, presses: 4 });
  now = await stats(r);
  check(r.proc.exitCode === null && (await count(r, ask, 'q')) === n + 4 && now.matched === was.matched + 4 && now.forwarded === was.forwarded,
    `⌘Q held down (4 key downs, repeats), page first: once each (${(await count(r, ask, 'q')) - n} on the page)`);
  was = now; n = await count(r, ask, 'q');
  await press(r, 'q', { noise: true, presses: 3 });
  now = await stats(r);
  check(r.proc.exitCode === null && (await count(r, ask, 'q')) === n + 3 && now.forwarded === was.forwarded + 3 && now.matched === was.matched,
    `⌘Q held down, menu first with other events between: once each (${(await count(r, ask, 'q')) - n} on the page)`);
  if (r.proc.exitCode !== null) throw new Error('Roar quit during the exactly-once checks');
  await cdpKey(r, ask, 'w');
  check(!!(await r.cdp.find(ask)), '⌘W leaves the viewer tab open');
  check((await keys(r, ask)).includes('Meta+w'), `⌘W reaches the page (${await keys(r, ask)})`);

  // A listed origin alone is not enough: the page must lock the keyboard or ask.
  const plain = `${origin}/plain`;
  await open(r, plain);
  await cdpKey(r, plain, 'w');
  check(!(await r.cdp.find(plain)), 'a listed page that neither locks nor asks: ⌘W still closes the tab');

  // The real viewer's way: Keyboard Lock in full screen, reported by ui/key-lock.js. A headless Roar is never the
  // active app, so Chromium refuses it real full screen ("not granted"); the page stands in fullscreenElement and
  // its fullscreenchange event. navigator.keyboard.lock() is the real one.
  const lock = `${origin}/lock`;
  await open(r, lock);
  const ev = async (expression) => (await r.cdp.send(lock, 'Runtime.evaluate', { userGesture: true, awaitPromise: true, returnByValue: true, expression }))?.result?.value;
  check(await ev(`!!window.__roarKeyLock`), 'key-lock.js runs on a listed page');
  check(await ev(`navigator.keyboard.lock().then(() => 'locked', (e) => 'error: ' + e.message)`) === 'locked', 'the page may lock the keyboard (no prompt on a listed site)');
  await cdpKey(r, lock, 'w');
  check(!(await r.cdp.find(lock)), 'locked but not in full screen: ⌘W still closes the tab');
  await open(r, lock);
  await ev(`navigator.keyboard.lock()`);
  await ev(`Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.documentElement }); document.dispatchEvent(new Event('fullscreenchange')); 1`);
  await sleep(500);
  await nativeKey(r, 'q');
  check(r.proc.exitCode === null && (await keys(r, lock)).includes('Meta+q'), `with Keyboard Lock ⌘Q reaches the page, Roar stays (${await keys(r, lock)})`);
  await cdpKey(r, lock, 'w');
  check(!!(await r.cdp.find(lock)) && (await keys(r, lock)).includes('Meta+w'), '⌘W reaches the locked page, the tab stays');
  await ev(`navigator.keyboard.unlock(); 1`);
  await sleep(500);
  await cdpKey(r, lock, 'w');
  check(!(await r.cdp.find(lock)), 'after navigator.keyboard.unlock() ⌘W closes the tab again');

  // Dropped from the list, a reloaded page loses the marker, though its renderer started while it was listed.
  await r.cdp.sidebar(`ask({ cmd: 'settings.set', settings: { keyPassthrough: '' } })`);
  await r.cdp.send(ask, 'Page.reload', {});
  await sleep(2000);
  const stale = await r.cdp.evaluate(ask, 'String(window.__roarKeyPassthrough)');
  check(stale === 'false' || stale === 'undefined', `a page reloaded after its site left the list loses the marker (${stale})`);
  await r.cdp.sidebar(`ask({ cmd: 'settings.set', settings: { keyPassthrough: ${JSON.stringify(origin)} } })`);

  // Any other origin, even when it asks: ⌘W closes the tab and ⌘Q quits.
  const other = `http://localhost:${port}/viewer?ask`;
  await open(r, other);
  check((await r.cdp.evaluate(other, 'typeof window.__roarKeyPassthrough')) === 'undefined', 'another origin gets no marker');
  // A scratch Roar's windows are veiled and frameless, so hiding and minimizing show no state here; the menu log
  // shows its Hide and Minimize items took the keys, as before this change.
  const menuBefore = (await stats(r)).menu;
  await nativeKey(r, 'h');
  await nativeKey(r, 'm');
  const menuAfter = (await stats(r)).menu.replace(/^-$/, '');
  check(menuAfter.endsWith('H1M1') && menuAfter.length === menuBefore.replace(/^-$/, '').length + 4 && !(await keys(r, other)).includes('Meta+h') && !(await keys(r, other)).includes('Meta+m'),
    `another origin: Hide and Minimize take ⌘H and ⌘M, the page doesn't (${menuAfter})`);
  await cdpKey(r, other, 'w');
  check(!(await r.cdp.find(other)), '⌘W on another origin closes the tab');
  await open(r, other);
  await nativeKey(r, 'q');
  check(await exited(r), '⌘Q on another origin quits Roar');

  // 2. An empty list turns it off.
  const off = await start('', false);
  runs.push(off.r);
  check(off.def === '', `the list starts empty: passthrough is off by default (${JSON.stringify(off.def)})`);
  await open(off.r, ask);
  const mark = () => off.r.cdp.evaluate(ask, 'String(window.__roarKeyPassthrough)');
  check((await mark()) === 'undefined', 'with the list empty, the viewer gets no marker');
  await off.r.cdp.sidebar(`ask({ cmd: 'settings.set', settings: { keyPassthrough: ${JSON.stringify(origin)} } })`);
  await sleep(500);
  check((await mark()) === 'true', 'listing the site while the page is open sets the marker');
  await off.r.cdp.sidebar(`ask({ cmd: 'settings.set', settings: { keyPassthrough: '' } })`);
  await sleep(500);
  check((await mark()) === 'false', 'emptying the list sets it false again');
  await cdpKey(off.r, ask, 'w');
  check(!(await off.r.cdp.find(ask)), 'with the list empty, ⌘W in the viewer closes the tab');
  await open(off.r, ask);
  await nativeKey(off.r, 'q');
  check(await exited(off.r), 'with the list empty, ⌘Q in the viewer quits Roar');

  // 3. Giving the keys back makes ⌘Q quit again: each case first shows ⌘Q held, then lets go. One Roar each.
  const release = async (what, url, take, give) => {
    const { r: q } = await start(origin, true);
    runs.push(q);
    await open(q, url);
    await take(q);
    await sleep(500);
    await nativeKey(q, 'q');
    if (q.proc.exitCode !== null || !(await keys(q, url)).includes('Meta+q')) return check(false, `${what}: ⌘Q was not held first`);
    await give(q);
    await sleep(800);
    await nativeKey(q, 'q');
    check(await exited(q), `${what}: ⌘Q quits Roar`);
  };
  const evq = (q, url, expression) => q.cdp.send(url, 'Runtime.evaluate', { userGesture: true, awaitPromise: true, returnByValue: true, expression });
  await release('the viewer asked, then sent on:false', ask, async () => {},
    (q) => evq(q, ask, `roarQuery({ request: JSON.stringify({ cmd: 'keys.pass', on: false }) }); 1`));
  await release('the viewer asked, then the tab went to another origin', ask, async () => {},
    (q) => q.cdp.send(ask, 'Page.navigate', { url: `http://localhost:${port}/viewer?ask` }).then(() => sleep(1500)));
  const fs = (on) => `Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => ${on ? 'document.documentElement' : 'null'} }); document.dispatchEvent(new Event('fullscreenchange')); 1`;
  await release('Keyboard Lock on, then full screen ends', `${origin}/lock`,
    async (q) => { await evq(q, `${origin}/lock`, `navigator.keyboard.lock()`); await evq(q, `${origin}/lock`, fs(true)); },
    (q) => evq(q, `${origin}/lock`, fs(false)));
} catch (e) { check(false, 'test run: ' + e.message); } finally {
  for (const r of runs) await r.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  srv.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
