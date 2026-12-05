// Forget this site (site.forget): a site's history, saved page text, cookies (host and domain cookies) and local
// storage go for the site and every subdomain, in the active space; other sites keep theirs. "history" leaves
// cookies and storage, "data" leaves history. Hosts are mapped to a local server. Headless scratch Roar.
// Usage: node tests/forget_site_test.mjs <Roar binary>
import { createServer } from 'node:http';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

// /set stores a host cookie, a site-wide domain cookie and a local storage value; every page titles itself with what it sees.
const page = `<script>
if (location.pathname.startsWith('/set')) {
  document.cookie = 'h=1; path=/; max-age=9999';
  document.cookie = 'd=1; domain=' + location.hostname.split('.').slice(-2).join('.') + '; path=/; max-age=9999';
  localStorage.k = 'v';
}
document.title = 'c:' + (document.cookie.split('; ').sort().join(',') || 'none') + '|ls:' + (localStorage.k || 'none');
</script>`;
const web = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(page); }).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const port = web.address().port;
const url = (host, path) => `http://${host}:${port}${path}`;

const r = await launch({ bin, args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
const sidebar = r.cdp.sidebar;
const tabs = async () => (await sidebar(`ask({cmd:'state'})`))?.tabs || [];
const open = (u) => sidebar(`ask({cmd:'run',id:${JSON.stringify('open:' + u)}})`);
const titleAt = (u) => until(async () => { const t = (await tabs()).find((x) => x.url === u && !x.loading); return t && t.title.startsWith('c:') ? t.title : ''; }, 15000);
const visit = async (u) => { await open(u); return titleAt(u); };
const closeOn = async (part) => { for (const t of (await tabs()).filter((x) => x.url.includes(part))) await sidebar(`ask({cmd:'tab.close',id:${t.id}})`); await sleep(800); };
const history = async () => JSON.stringify(await sidebar(`ask({cmd:'history.list', q:'', limit: 500})`));
const forget = async (host, what) => { await sidebar(`ask({cmd:'site.forget', host:'${host}', what:'${what}'})`); await sleep(+(process.env.FORGET_WAIT || 2500)); };
let n = 0;
// What a fresh page on host sees (a new path each time, so nothing comes from an open tab).
const seen = async (host) => { const u = url(host, `/read${++n}`); const t = await visit(u); await closeOn(`/read${n}`); return t; };

try {
  // The first tab is the start page; let it settle before opening sites.
  await until(async () => (await tabs()).length && !(await tabs()).some((t) => t.loading), 15000); await sleep(1000);
  { const v = await visit(url('www.site.test', '/set')); check(v === 'c:d=1,h=1|ls:v', `www.site.test stores its cookies and local storage (${v})`); }
  check((await visit(url('app.site.test', '/set'))) === 'c:d=1,h=1|ls:v', 'app.site.test stores its own');
  { const v = await visit(url('other.test', '/set')); check(v === 'c:d=1,h=1|ls:v', `other.test stores its own (control) (${v})`); }
  await sleep(1500);
  await closeOn('site.test');

  // History only.
  await forget('www.site.test', 'history');
  let h = await history();
  check(!h.includes('site.test:') && h.includes('other.test:'), 'history: the site and its subdomains leave history, other sites stay');
  { const v = await seen('app.site.test'); check(v === 'c:d=1,h=1|ls:v', `history: cookies and local storage are kept (${v})`); }

  // Data only: build history back up first.
  await visit(url('www.site.test', '/again')); await sleep(1200); await closeOn('site.test');
  await forget('app.site.test', 'data');
  h = await history();
  check(h.includes('www.site.test:'), 'data: history is kept');
  { const v = await seen('app.site.test'); check(v === 'c:none|ls:none', `data: a subdomain's cookies and local storage are gone (${v})`); }
  { const v = await seen('www.site.test'); check(v === 'c:none|ls:none', `data: the sister subdomain's are gone too (${v})`); }
  { const v = await seen('other.test'); check(v === 'c:d=1,h=1|ls:v', `data: another site keeps its cookies and local storage (${v})`); }

  // Everything.
  await visit(url('www.site.test', '/set2')); await sleep(1200); await closeOn('site.test');
  await forget('site.test', 'all');
  h = await history();
  check(!h.includes('site.test:'), 'all: history is gone');
  { const v = await seen('www.site.test'); check(v === 'c:none|ls:none', `all: cookies and local storage are gone (${v})`); }
  { const v = await seen('other.test'); check(v === 'c:d=1,h=1|ls:v' && (await history()).includes('other.test:'), `all: another site keeps everything (${v})`); }

  // Open tabs: forgetting history closes the site's tabs in the space (subdomains too) without a reload, so
  // nothing files the site again: no history, no Recently Closed entry. A pinned tab keeps its pin, unloaded.
  const state = async () => (await sidebar(`ask({cmd:'state'})`)) || {};
  const onSite = (u) => /site\.test:/.test(u || '');
  await visit(url('www.site.test', '/live1'));
  await visit(url('app.site.test', '/live2'));
  await visit(url('www.site.test', '/pin'));
  { const t = (await tabs()).find((x) => x.url.endsWith('/pin')); await sidebar(`ask({cmd:'tab.pin',id:${t.id},pinned:true})`); }
  await visit(url('other.test', '/live3'));
  await sleep(2000);
  check((await history()).includes('www.site.test:'), 'open tabs: the site is in history before forgetting');
  await forget('site.test', 'history');
  await sleep(4000);
  {
    const ts = await tabs();
    const live = ts.filter((x) => onSite(x.url) && !x.pinned);
    check(live.length === 0, `open tabs: the site's tabs are closed, subdomains too (${live.length} left)`);
    const pin = ts.filter((x) => onSite(x.url) && x.pinned);
    check(pin.length === 1 && !pin[0].loading, `open tabs: the pinned tab keeps its pin (${pin.length})`);
    check(ts.some((x) => x.url.includes('other.test') && x.url.endsWith('/live3')), 'open tabs: another site\'s tab stays open');
  }
  h = await history();
  check(!h.includes('site.test:'), `open tabs: history has no entry for the site a few seconds later`);
  check(h.includes('other.test:'), 'open tabs: another site stays in history');
  {
    const a = (await state()).archive || [];
    const hits = JSON.stringify(a).match(/site\.test:/g) || [];
    check(hits.length === 0, `open tabs: Recently Closed has no entry for the site (${hits.length})`);
  }
} finally {
  await r.stop();
  web.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
