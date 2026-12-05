// New tabs and ghost tabs: ⌘T (run newTab) opens a ghost tab only from a ghost tab, so a normal tab
// gives a normal one while ghost tabs stay open; New Ghost Tab always gives a ghost; the new-tab bar's
// Ghost chip (commandbar.ghost) switches the tab it will open either way. Headless scratch Roar.
// Usage: node tests/ghost_new_tab_test.mjs <Roar binary>
import { createServer } from 'node:http';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const web = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(`<title>${req.url.slice(1)}</title>`); }).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const r = await launch({ bin });
const sidebar = r.cdp.sidebar;
const tabs = async () => (await sidebar(`ask({cmd:'state'})`))?.tabs || [];
const bar = (js) => r.cdp.evaluate('command.html', js);
// Opens path through the new-tab bar the way ⌘T (newTab) or ⇧⌘N (newGhostTab) does; flip clicks the Ghost chip first.
const viaBar = async (cmd, path, flip = false) => {
  await sidebar(`ask({cmd:'run',id:'${cmd}'})`);
  await until(() => bar(`!document.getElementById('ghost').hidden`), 5000);
  await sleep(200);
  const chip = await bar(`({hidden: document.getElementById('ghost').hidden, on: document.getElementById('ghost').getAttribute('aria-pressed')})`);
  if (flip) { await bar(`document.getElementById('ghost').dispatchEvent(new MouseEvent('mousedown', {bubbles: true}))`); await sleep(300); }
  const after = await bar(`document.getElementById('ghost').getAttribute('aria-pressed')`);
  await bar(`ask({cmd:'open', text: ${JSON.stringify(site + '/' + path)}, newTab: true})`);
  const t = await until(async () => (await tabs()).find((x) => x.url === `${site}/${path}`), 10000);
  return { chip, after, ghost: t ? !!t.ghost : null, id: t?.id };
};

try {
  // The bar's page loads with the window; wait until it answers before the first new tab.
  await until(() => bar(`!!window.roar && !!document.getElementById('ghost')`), 15000);
  const g = await viaBar('newGhostTab', 'g1');
  check(g.ghost === true && g.chip.on === 'true' && !g.chip.hidden, `New Ghost Tab opens a ghost tab, chip shown pressed (${JSON.stringify(g)})`);
  const g2 = await viaBar('newTab', 'g2');
  check(g2.ghost === true && g2.chip.on === 'true', `⌘T from a ghost tab opens a ghost tab (${JSON.stringify(g2)})`);
  const normal = (await tabs()).find((x) => !x.ghost);
  check(!!normal, 'a normal tab is there to switch to');
  await sidebar(`ask({cmd:'tab.activate',id:${normal.id}})`);
  await sleep(500);
  const n = await viaBar('newTab', 'n1');
  check(n.ghost === false && n.chip.on === 'false', `⌘T from a normal tab opens a normal tab while ghost tabs are open (${JSON.stringify(n)})`);
  await sidebar(`ask({cmd:'tab.activate',id:${g2.id}})`);
  await sleep(500);
  const out = await viaBar('newTab', 'n2', true);
  check(out.ghost === false && out.after === 'false', `the Ghost chip turns a ghost new tab into a normal one (${JSON.stringify(out)})`);
  const into = await viaBar('newTab', 'g3', true);
  check(into.ghost === true && into.after === 'true', `the chip turns a normal new tab into a ghost one (${JSON.stringify(into)})`);
  await sidebar(`ask({cmd:'commandbar',newTab:false})`);
  await sleep(400);
  check(await bar(`document.getElementById('ghost').hidden`) === true, 'the chip is hidden when the bar edits the current tab');
  await bar(`ask({cmd:'commandbar.hide'})`);
} finally {
  await r.stop();
  web.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
