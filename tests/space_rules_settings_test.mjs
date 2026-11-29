// Settings > Spaces "Open links from other apps in" as rows, in a headless scratch Roar (needs a build): saved rules load
// as rows, moving, adding, editing and removing a row saves settings.spaceRules, an empty site and a deleted space are
// flagged. Usage: node tests/space_rules_settings_test.mjs <Roar binary> [screenshot dir] (light and dark shots).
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
  await cdp.sidebar(`ask({cmd:'space.rename',id:${s0.spaces[0].id},name:'Me'})`);
  await cdp.sidebar(`ask({cmd:'space.add',name:'Work'})`);
  await cdp.sidebar(`ask({cmd:'space.add',name:'EOAO'})`);
  await cdp.sidebar(`ask({cmd:'space.switch',id:${s0.spaces[0].id}})`);  // Settings opens in Me, which stays.
  // "Design" names no space: a rule left behind by a deleted one.
  const saved = 'github.com/acme Work\nfigma.com EOAO\n*.atlassian.net Work\nnotion.so Design';
  await cdp.sidebar(`ask({cmd:'settings.set',settings:{spaceRules:${JSON.stringify(saved)}}})`);
  await cdp.sidebar(`ask({cmd:'open',text:'roar://ui/settings.html#tabs',newTab:true})`);
  const S = 'settings.html';
  await cdp.waitFor(S);
  const st = (e) => cdp.evaluate(S, e);
  await until(() => st(`document.querySelectorAll('#space-rules [data-i]').length === 4`));
  const rows = () => st(`[...document.querySelectorAll('#space-rules [data-i]')].map((li) => li.querySelector('[data-lr-site]').value + ' ' + li.querySelector('[data-lr-space]').value).join('\\n')`);
  const stored = async () => (await state()).settings.spaceRules;
  check(await rows() === saved, 'saved rules load as rows, in order');
  check(await st(`!document.querySelector('#space-rules')?.closest('section').querySelector('textarea')`), 'no text box left');
  check(await st(`[...document.querySelector('#space-rules [data-i] [data-lr-space]').options].map((o) => o.text).join()`) === 'Me,Work,EOAO', 'space menu lists the spaces');
  const err = (i) => st(`document.querySelector('#space-rules [data-i="${i}"] .lr-err').textContent`);
  check(await st(`document.querySelector('#space-rules [data-i="3"] [data-lr-space]').selectedOptions[0].text`) === 'Design (deleted space)', 'a deleted space shows as (deleted space)');
  check(/deleted/.test(await err(3)) && await st(`document.querySelector('#space-rules [data-i="3"] [data-lr-space]').getAttribute('aria-invalid')`) === 'true', 'and is flagged: ' + await err(3));
  check(!(await err(0)) && !(await err(1)) && !(await err(2)), 'good rows are not flagged');
  check(await st(`document.querySelector('#space-rules [data-i="0"] [data-lr-site]').getAttribute('aria-label')`) === 'Rule 1 site'
    && await st(`document.querySelector('#space-rules [data-i="0"] [data-lr-remove]').getAttribute('aria-label')`) === 'Remove rule 1: github.com/acme'
    && /^Rule 1 of 4: github\.com\/acme to Work\. Arrow keys move it\.$/.test(await st(`document.querySelector('#space-rules [data-i="0"] [data-lr-grip]').getAttribute('aria-label')`)), 'rows name their controls for VoiceOver');
  check(/figma\.com \(with its subdomains\)/.test(await st(`document.getElementById('lr-site-hint').textContent`)) && /lr-site-hint/.test(await st(`document.querySelector('#space-rules [data-lr-site]').getAttribute('aria-describedby')`)), 'the site field describes paths, domains and patterns');

  // Arrow Up on the third row's handle puts it first; focus stays on the handle.
  await st(`(() => { const g = document.querySelector('#space-rules [data-i="2"] [data-lr-grip]'); g.focus(); g.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); g.ownerDocument.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); return true; })()`);
  const order1 = '*.atlassian.net Work\ngithub.com/acme Work\nfigma.com EOAO\nnotion.so Design';
  check(await until(async () => (await stored()) === order1), 'Arrow Up twice moves it to the top and saves the order');
  check(await st(`document.activeElement.matches('[data-i="0"] [data-lr-grip]')`), 'focus follows the moved row');

  // Picking a space for the deleted one saves it and drops the flag.
  await st(`(() => { const s = document.querySelector('#space-rules [data-i="3"] [data-lr-space]'); s.value = 'Work'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  check(await until(async () => (await stored()).endsWith('notion.so Work')), 'picking a space saves it');
  check(!(await err(3)) && await st(`![...document.querySelector('#space-rules [data-i="3"] [data-lr-space]').options].some((o) => /deleted/.test(o.text))`), 'and the (deleted space) entry goes');

  // Add rule: a new row with the cursor in its site; empty is flagged once left, never saved.
  await st(`document.getElementById('lr-add').click()`);
  check(await st(`document.activeElement.matches('[data-i="4"] [data-lr-site]')`), 'Add rule puts the cursor in a new site field');
  check(!(await err(4)), 'not flagged while you type');
  await st(`document.getElementById('lr-add').focus()`);
  check(/Enter a site/.test(await err(4)) && await st(`document.querySelector('#space-rules [data-i="4"] [data-lr-site]').getAttribute('aria-invalid')`) === 'true', 'an empty site is flagged once left: ' + await err(4));
  await sleep(300);
  check((await stored()).split('\n').length === 4, 'and not saved');
  const type = (i, v) => st(`(() => { const x = document.querySelector('#space-rules [data-i="${i}"] [data-lr-site]'); x.value = ${JSON.stringify(v)}; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await type(4, 'https://linear.app');
  check(await until(async () => (await stored()).endsWith('\nlinear.app Work')), 'typing a site saves it, without https://, in the last row\'s space');
  await type(4, 'linear .app');
  check(/spaces/.test(await err(4)), 'a site with a space inside is flagged');
  await type(4, 'linear.app');

  // Remove takes the row out and keeps the keyboard in the list.
  await st(`document.querySelector('#space-rules [data-i="1"] [data-lr-remove]').click()`);
  const order2 = '*.atlassian.net Work\nfigma.com EOAO\nnotion.so Work\nlinear.app Work';
  check(await until(async () => (await stored()) === order2), 'Remove deletes its rule');
  check(await st(`document.activeElement.matches('[data-i="1"] [data-lr-remove]')`), 'focus moves to the next row\'s Remove');

  // A space removed while Settings is open: its rule is flagged on the next repaint.
  await st(`document.activeElement.blur(), true`);
  const eoao = (await state()).spaces.find((x) => x.name === 'EOAO').id;
  await cdp.sidebar(`ask({cmd:'space.remove',id:${eoao}})`);
  await st(`refresh().then(() => true)`);
  check(await until(async () => /deleted/.test(await err(1))), 'removing a space flags its rules: ' + await err(1));
  check((await stored()) === order2, 'the rule itself stays saved');

  // Reset settings (or any change made elsewhere) replaces the rows.
  await cdp.sidebar(`ask({cmd:'settings.set',settings:{spaceRules:'github.com Work'}})`);
  await st(`refresh().then(() => true)`);
  check(await until(async () => (await rows()) === 'github.com Work'), 'new saved text replaces the rows');

  if (shots) {
    // Light and dark, with a deleted space and a new empty row flagged.
    await cdp.sidebar(`ask({cmd:'space.add',name:'EOAO'})`);
    await cdp.sidebar(`ask({cmd:'space.switch',id:${s0.spaces[0].id}})`);
    await cdp.sidebar(`ask({cmd:'settings.set',settings:{spaceRules:${JSON.stringify('github.com/acme Work\nfigma.com EOAO\n*.atlassian.net Work\nnotion.so Design')}}})`);
    await st(`refresh().then(() => true)`);
    await until(async () => (await rows()).split('\n').length === 4);
    // The page lost focus to the space switches, so leaving the new site field is sent by hand.
    await st(`document.getElementById('lr-add').click(), document.activeElement.dispatchEvent(new FocusEvent('focusout', { bubbles: true })), document.activeElement.blur(), true`);
    const t = await cdp.find(S);
    const ws = new WebSocket(t.webSocketDebuggerUrl, { headers: { 'X-Roar-Token': readFileSync(join(r.data, 'cdp-token'), 'utf8').trim() } });
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0;
    const call = (method, params = {}) => new Promise((ok) => { const n = ++id; ws.addEventListener('message', function on(e) { const m = JSON.parse(e.data); if (m.id === n) { ws.removeEventListener('message', on); ok(m.result); } }); ws.send(JSON.stringify({ id: n, method, params })); });
    await call('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 2, mobile: false });
    for (const scheme of ['light', 'dark']) {
      await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await sleep(300);
      const box = (await call('Runtime.evaluate', { expression: `(() => { const h = [...document.querySelectorAll('#tabs h3')].find((x) => x.textContent === 'Spaces'); h.scrollIntoView(); const a = h.getBoundingClientRect(), b = document.querySelector('.lr-row').getBoundingClientRect(); return { x: a.left - 16, y: a.top - 12, width: b.right - a.left + 32, height: b.bottom - a.top + 24 }; })()`, returnByValue: true })).result.value;
      const shot = await call('Page.captureScreenshot', { clip: { ...box, scale: 1 } });
      writeFileSync(join(shots, `roar-link-rules-${scheme}.png`), Buffer.from(shot.data, 'base64'));
      check(!!shot.data, `screenshot (${scheme})`);
    }
    ws.close();
  }
} finally {
  await r.stop();
}
process.exit(failed ? 1 : 0);
