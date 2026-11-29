// Settings > Spaces as rows, in a headless scratch Roar (needs a build): new spaces get a color, every row sets what the
// sidebar's space menu sets (name, color, icon, agents, remove) plus the order, Add space stays in Settings, and the
// columns line up. Usage: node tests/space_settings_test.mjs <Roar binary> [screenshot dir] (light and dark shots).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, until, sleep } from './lib/cdp-probe.mjs';

const [bin, shots] = process.argv.slice(2);
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
const r = await launch({ bin });
try {
  const { cdp } = r;
  await cdp.waitFor('sidebar');
  await until(() => cdp.sidebar(`typeof ask === 'function'`));
  const state = async () => { const s = await cdp.sidebar(`ask({cmd:'state'})`); return typeof s === 'string' ? JSON.parse(s) : s; };
  const s0 = await state();
  const me = s0.spaces[0].id;
  await cdp.sidebar(`ask({cmd:'space.rename',id:${me},name:'Me'})`);
  await cdp.sidebar(`ask({cmd:'space.color',id:${me},color:'#12a594'})`);
  await cdp.sidebar(`ask({cmd:'space.add',name:'Work'})`);
  await cdp.sidebar(`ask({cmd:'run',id:'newSpace'})`);  // The sidebar's New space, as the command bar and menus send it.
  let s = await state();
  const [, work, third] = s.spaces;
  check(work.color === '#e5484d' && third.color === '#f76b15', `new spaces take the first free swatches (${work.color}, ${third.color})`);
  await cdp.sidebar(`ask({cmd:'space.rename',id:${third.id},name:'EOAO'})`);
  await cdp.sidebar(`ask({cmd:'space.switch',id:${me}})`);
  await cdp.sidebar(`ask({cmd:'open',text:'roar://ui/settings.html#tabs',newTab:true})`);
  const S = 'settings.html';
  await cdp.waitFor(S);
  const st = (e) => cdp.evaluate(S, e);
  const row = (id) => `document.querySelector('#space-list [data-sp="${id}"]')`;
  await until(() => st(`document.querySelectorAll('#space-list [data-sp]').length === 3`));
  const names = () => st(`[...document.querySelectorAll('#space-list [data-sp-name]')].map((x) => x.value).join()`);
  check(await names() === 'Me,Work,EOAO', 'a row per space, in sidebar order');
  check(!(await st(`!!document.getElementById('spaces')`)), 'the old one-line list is gone');
  check(await st(`${row(me)}.querySelector('.sp-face').classList.contains('current') && !${row(work.id)}.querySelector('.sp-face').classList.contains('current')`), 'the current space\'s face is lit');
  check(await st(`${row(me)}.querySelector('[data-sp-remove]').classList.contains('sp-gone') && !${row(work.id)}.querySelector('[data-sp-remove]').classList.contains('sp-gone')`), 'the first space can\'t be removed, the others can');
  check(await st(`[...document.querySelectorAll('#space-list kbd')].map((k) => k.textContent).join()`) === '⌃1,⌃2,⌃3', 'each row shows its shortcut');
  check(await st(`getComputedStyle(${row(work.id)}).getPropertyValue('--dot').trim()`) === '#e5484d', 'the face takes the space color');
  // "Aligns": the switches, shortcuts and Remove buttons sit in one column each, whatever the names.
  const xs = (sel) => st(`[...document.querySelectorAll('#space-list ${sel}')].map((x) => Math.round(x.getBoundingClientRect().left)).join()`);
  for (const sel of ['.sp-agents', 'kbd', '[data-sp-remove]', '[data-sp-name]', '.sp-swatches']) {
    const v = (await xs(sel)).split(',');
    check(v.length === 3 && v.every((x) => x === v[0]), `${sel} line up (${v.join(' ')})`);
  }

  // Rename: Enter saves; focus stays in the field.
  const type = (id, sel, v, key) => st(`(() => { const x = ${row(id)}.querySelector('${sel}'); x.focus(); x.value = ${JSON.stringify(v)}; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new KeyboardEvent('keydown', { key: '${key || 'Enter'}', bubbles: true })); return true; })()`);
  await type(work.id, '[data-sp-name]', 'Office');
  check(await until(async () => (await state()).spaces.find((x) => x.id === work.id).name === 'Office'), 'Enter in a name renames the space');
  check(await until(() => st(`document.activeElement === ${row(work.id)}.querySelector('[data-sp-name]')`)), 'the cursor stays in the name');
  await type(work.id, '[data-sp-name]', '   ');
  await sleep(300);
  check((await state()).spaces.find((x) => x.id === work.id).name === 'Office' && await st(`${row(work.id)}.querySelector('[data-sp-name]').value`) === 'Office', 'an empty name goes back to the saved one');
  await type(work.id, '[data-sp-name]', 'Offi', 'Escape');
  check(await st(`${row(work.id)}.querySelector('[data-sp-name]').value`) === 'Office', 'Escape undoes typing');

  // Color: a click saves it; arrows move through the radio group.
  await st(`${row(third.id)}.querySelector('[data-sp-color="#8e4ec6"]').click(), true`);
  check(await until(async () => (await state()).spaces.find((x) => x.id === third.id).color === '#8e4ec6'), 'clicking a swatch sets the color');
  check(await until(() => st(`document.activeElement === ${row(third.id)}.querySelector('[data-sp-color="#8e4ec6"]') && document.activeElement.getAttribute('aria-checked') === 'true'`)), 'the picked swatch is checked and focused');
  check(await st(`${row(third.id)}.querySelectorAll('[data-sp-color][tabindex="0"]').length`) === 1, 'one tab stop per color group');
  await st(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })), true`);
  check(await until(async () => (await state()).spaces.find((x) => x.id === third.id).color === '#d6409f'), 'Arrow Right picks the next color');
  await st(`${row(third.id)}.querySelector('[data-sp-color=""]').click(), true`);
  check(await until(async () => (await state()).spaces.find((x) => x.id === third.id).color === ''), 'Default clears the color');
  await st(`${row(third.id)}.querySelector('[data-sp-color="#0090ff"]').click(), true`);
  await until(async () => (await state()).spaces.find((x) => x.id === third.id).color === '#0090ff');

  // Icon: an emoji replaces the dot, empty brings it back.
  await type(third.id, '[data-sp-icon]', '🦁');
  check(await until(async () => (await state()).spaces.find((x) => x.id === third.id).icon === '🦁'), 'an icon saves');
  check(await until(() => st(`${row(third.id)}.querySelector('.sp-face').classList.contains('icon') && ${row(third.id)}.querySelector('.sp-face').textContent === '🦁'`)), 'and shows in the face');

  // Agents: the switch is the same flag as Settings > Agents and the sidebar dot's ring.
  await st(`(() => { const c = ${row(work.id)}.querySelector('[data-sp-agents]'); c.click(); return true; })()`);
  check(await until(async () => (await state()).spaces.find((x) => x.id === work.id).agents === false), 'the Agents switch turns agent access off');
  check(await until(() => st(`document.querySelector('[data-space-agents="${work.id}"]').checked === false && !${row(work.id)}.querySelector('.sp-face').classList.contains('agents')`)), 'Settings > Agents and the face follow');

  // Order: Arrow Up on a handle moves the space, with the sidebar dots and ⌃ keys.
  await st(`(() => { const g = ${row(third.id)}.querySelector('[data-sp-grip]'); g.focus(); g.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); return true; })()`);
  check(await until(async () => (await state()).spaces.map((x) => x.name).join() === 'Me,EOAO,Office'), 'Arrow Up moves the space up');
  check(await until(async () => (await names()) === 'Me,EOAO,Office' && await st(`document.activeElement === ${row(third.id)}.querySelector('[data-sp-grip]')`)), 'the rows follow and focus stays on its handle');
  check(await until(() => cdp.sidebar(`[...document.querySelectorAll('#spaces [data-space]')].map((b) => b.dataset.space).join()`).then((v) => v === [me, third.id, work.id].join())), 'the sidebar dots follow');

  // Add space: stays in Settings, new row with the cursor in its name, and a color of its own.
  await st(`document.getElementById('space-add').click(), true`);
  check(await until(async () => (await state()).spaces.length === 4), 'Add space adds one');
  s = await state();
  const added = s.spaces.at(-1);
  check(s.activeSpace === me, 'and leaves you in the space Settings is open in');
  check(!!added.color && new Set(s.spaces.map((x) => x.color)).size === 4, `with a color no other space has (${added.color})`);
  check(await until(() => st(`document.activeElement === ${row(added.id)}?.querySelector('[data-sp-name]')`)), 'the cursor is in the new name');
  await type(added.id, '[data-sp-name]', 'Side project');
  check(await until(async () => (await state()).spaces.at(-1).name === 'Side project'), 'and typing names it');

  // A change made in the sidebar shows when Settings repaints.
  await st(`document.activeElement.blur(), true`);
  await cdp.sidebar(`ask({cmd:'space.rename',id:${work.id},name:'Work'})`);
  await st(`refresh().then(() => true)`);
  check(await until(async () => (await names()) === 'Me,EOAO,Work,Side project'), 'a sidebar rename shows in Settings');

  if (shots) {
    const t = await cdp.find(S);
    const ws = new WebSocket(t.webSocketDebuggerUrl, { headers: { 'X-Roar-Token': readFileSync(join(r.data, 'cdp-token'), 'utf8').trim() } });
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0;
    const call = (method, params = {}) => new Promise((ok) => { const n = ++id; ws.addEventListener('message', function on(e) { const m = JSON.parse(e.data); if (m.id === n) { ws.removeEventListener('message', on); ok(m.result); } }); ws.send(JSON.stringify({ id: n, method, params })); });
    await call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 2, mobile: false });
    for (const scheme of ['light', 'dark']) {
      await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await sleep(300);
      const box = (await call('Runtime.evaluate', { expression: `(() => { const h = document.getElementById('sp-label'); h.scrollIntoView(); const a = h.getBoundingClientRect(), b = document.querySelector('.sp-foot').getBoundingClientRect(), m = document.querySelector('main').getBoundingClientRect(); return { x: m.left - 16, y: a.top - 12, width: m.width + 32, height: b.bottom - a.top + 24 }; })()`, returnByValue: true })).result.value;
      const shot = await call('Page.captureScreenshot', { clip: { ...box, scale: 1 } });
      writeFileSync(join(shots, `roar-settings-spaces-${scheme}.png`), Buffer.from(shot.data, 'base64'));
      check(!!shot.data, `screenshot (${scheme})`);
    }
    ws.close();
  }
} finally {
  await r.stop();
}
process.exit(failed ? 1 : 0);
