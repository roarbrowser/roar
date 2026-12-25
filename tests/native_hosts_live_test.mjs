// Desktop apps that registered with Chrome only: an extension reaches its app through Roar's copy of the manifest when
// no space open to agents has the extension, or once it is allowed in Settings > Extensions. Checked: both ways, the
// setting, an app's own manifest, broken manifests, and what CDP clients (agents) can use before and after.
// Headless scratch Roar with a made-up home folder, host and extension, which reports to this script's web server.
// Usage: node tests/native_hosts_live_test.mjs <Roar binary>
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, sleep, until } from './lib/cdp-probe.mjs';

const bin = process.argv[2];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const reports = new Map();
let ext = '';
const web = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/report') { reports.set(url.searchParams.get('n'), url.searchParams.get('r')); return res.end('ok'); }
  res.setHeader('content-type', 'text/html');
  res.end(`<title>${url.pathname.slice(1)}</title>` + (url.pathname === '/framed' ? `<iframe src="chrome-extension://${ext}/frame.html"></iframe>` : 'page'));
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const site = `http://127.0.0.1:${web.address().port}`;

const work = realpathSync(mkdtempSync(join(tmpdir(), 'roar-native-')));
const home = join(work, 'home'), dir = join(work, 'ext'), data = join(work, 'data');
const chrome = join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts'), own = join(data, 'NativeMessagingHosts');
for (const d of [chrome, dir, data]) mkdirSync(d, { recursive: true });
ext = [...createHash('sha256').update(dir).digest('hex').slice(0, 32)].map((c) => 'abcdefghijklmnop'[parseInt(c, 16)]).join('');

// Answers one message with its own file name.
const host = (name) => {
  const p = join(work, name);
  writeFileSync(p, `#!/usr/bin/python3 -I
import sys,struct,os
n=sys.stdin.buffer.read(4)
while len(n)==4:
  sys.stdin.buffer.read(struct.unpack('<I',n)[0]); o=('"'+os.path.basename(sys.argv[0])+'"').encode()
  sys.stdout.buffer.write(struct.pack('<I',len(o))+o); sys.stdout.buffer.flush()
  n=sys.stdin.buffer.read(4)
`);
  chmodSync(p, 0o755);
  return p;
};
const HOST = 'org.example.app';
const manifest = (name, path, ids = [ext]) => JSON.stringify({ name, description: 'Example app', path, type: 'stdio', allowed_origins: ids.map((i) => `chrome-extension://${i}/`) }, null, 2);
writeFileSync(join(chrome, HOST + '.json'), manifest(HOST, host('chrome_app')));
writeFileSync(join(chrome, 'org.example.broken.json'), '{broken');
writeFileSync(join(chrome, 'org.example.other.json'), manifest('org.example.other', host('other_app'), ['a'.repeat(32)]));
const chromeFiles = () => JSON.stringify(readdirSync(chrome).sort().map((f) => [f, readFileSync(join(chrome, f), 'utf8')]));
const chromeBefore = chromeFiles();
const copies = () => (existsSync(own) ? readdirSync(own).filter((f) => f.startsWith('org.example')) : []);

const SEND = (h) => `chrome.runtime.sendNativeMessage('${h}', {hi: 1}).then((a) => a, (e) => 'ERR ' + e.message)`;
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'Desktop app probe', version: '1.0', permissions: ['nativeMessaging'], host_permissions: ['http://127.0.0.1/*'],
  background: { service_worker: 'sw.js' }, options_page: 'options.html',
  content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['cs.js'] }],
  web_accessible_resources: [{ resources: ['frame.html'], matches: ['http://127.0.0.1/*'] }],
}));
// "hold" keeps a connection open, "held" uses it again.
writeFileSync(join(dir, 'sw.js'), `let port, next; const tell = (n, r) => fetch('${site}/report?n=' + n + '&r=' + encodeURIComponent(r));
chrome.runtime.onMessage.addListener((m) => {
  if (m.host === 'hold') { port = chrome.runtime.connectNative('${HOST}'); port.onMessage.addListener((a) => tell(next, a)); port.onDisconnect.addListener(() => { port = null; }); }
  if (m.host === 'hold' || m.host === 'held') { next = m.n; if (port) port.postMessage({ hi: 1 }); else tell(m.n, 'closed'); return; }
  chrome.runtime.sendNativeMessage(m.host, {hi: 1}).then((a) => a, (e) => 'ERR ' + e.message)
  .then((r) => fetch('${site}/report?n=' + m.n + '&r=' + encodeURIComponent(r))); });`);
writeFileSync(join(dir, 'cs.js'), `const m = /^\\/ask\\/(\\d+)\\/(.+)$/.exec(location.pathname); if (m) chrome.runtime.sendMessage({ n: m[1], host: m[2] });`);
for (const p of ['frame', 'options']) writeFileSync(join(dir, p + '.html'), `<title>probe ${p}</title>${p}`);

const r = await launch({ bin, data, args: ['--load-extension=' + dir], env: { HOME: home } });
const ask = async (o) => { const v = await r.cdp.sidebar(`ask(${JSON.stringify(o)}).then((x) => typeof x === 'string' ? x : JSON.stringify(x), (e) => JSON.stringify({ error: e.message }))`); try { return JSON.parse(v); } catch { return v; } };
const open = (url) => ask({ cmd: 'run', id: 'open:' + url });
let n = 0;
// What the extension itself gets, asked from a page of its own.
const connects = async (h = HOST) => { const k = String(++n); await open(`${site}/ask/${k}/${h}`); return until(async () => reports.get(k), 12000); };
const NONE = 'ERR Specified native messaging host not found.';

const socks = [];
async function agent() {
  const token = readFileSync(join(data, 'cdp-token'), 'utf8').trim(), headers = { 'X-Roar-Token': token };
  const v = await (await fetch(`http://127.0.0.1:${r.port}/json/version`, { headers })).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl, { headers }), waits = new Map(), events = [];
  let id = 0;
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) waits.get(m.id)?.(m.error ? { error: m.error } : m.result); else events.push(m); };
  socks.push(ws);
  const send = (method, params = {}, sessionId) => new Promise((ok) => { const k = ++id; waits.set(k, ok); ws.send(JSON.stringify({ id: k, method, params, ...(sessionId ? { sessionId } : {}) })); setTimeout(() => ok({ error: { message: 'timeout' } }), 6000); });
  const targets = async () => (await send('Target.getTargets', { filter: [{}] })).targetInfos || [];
  const run = async (s, expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, s))?.result?.value;
  const attach = async (t) => (t ? (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId : undefined);
  return { send, targets, run, attach, events };
}

try {
  check(!!(await r.cdp.waitFor('sidebar')), 'Roar starts');
  const a = await agent();
  const worker = async () => (await a.targets()).find((t) => t.type === 'service_worker' && t.url.includes(ext));
  const mine = async () => (await a.targets()).filter((t) => t.url.startsWith(`chrome-extension://${ext}/`) && !t.url.endsWith('frame.html')).map((t) => t.type);
  await until(worker);

  // A space open to agents, nothing allowed yet.
  const app = await until(async () => (await ask({ cmd: 'extensions.native' })).apps?.find((x) => x.id === ext));
  check(app?.on === false && app?.name === 'Desktop app probe' && app?.app === 'Example app', `Settings lists the extension, not allowed yet (${JSON.stringify(app)})`);
  check(await connects() === NONE, 'in a space open to agents the extension does not connect by itself');
  check(copies().length === 0, 'and nothing was copied');
  const early = await a.attach(await worker());
  check(await a.run(early, SEND(HOST)) === NONE, "an agent in the extension's worker gets no app");
  await open(`${site}/framed`);
  const framed = await until(async () => (await a.targets()).find((t) => t.type === 'page' && t.url === `${site}/framed`));
  const page = await a.attach(framed);
  await a.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, page);
  const frame = await until(async () => a.events.find((e) => e.method === 'Target.attachedToTarget' && e.params.targetInfo.type === 'iframe' && e.sessionId === page));
  check(!!frame, "an agent reaches the extension's frame in a page");
  check(await a.run(frame?.params.sessionId, SEND(HOST)) === NONE, 'and gets no app there either');

  const opt = await a.attach(await a.send('Target.createTarget', { url: `chrome-extension://${ext}/options.html` }));
  await sleep(1000);
  check(await a.run(opt, SEND(HOST)) === NONE, "nor in a page of the extension");

  // Allowed by the person.
  await ask({ cmd: 'extensions.native', id: ext, on: true });
  check(await connects() === 'chrome_app', 'allowed in Settings: it connects, without a restart');
  check(copies().join() === HOST + '.json', `only that app was copied (${copies()})`);
  check((await mine()).length === 0, "its worker is off limits to agents");
  check(await a.run(early, '1') === undefined && await a.run(opt, '1') === undefined, 'also to one that was attached before');
  await open(`chrome-extension://${ext}/options.html`); await open('chrome://extensions/'); await sleep(2500);
  const tabs = (await ask({ cmd: 'state' })).tabs.map((t) => t.url);
  check(tabs.some((u) => u.endsWith('options.html')) && tabs.some((u) => u.startsWith('chrome://extensions')), "the person opens its page and chrome://extensions");
  check((await mine()).length === 0 && !(await a.targets()).some((t) => t.url.startsWith('chrome://extensions')), 'agents see neither');
  for (const url of [`chrome-extension://${ext}/options.html`, 'chrome://extensions/', 'CHROME://Extensions'])
    check(!!(await a.send('Target.createTarget', { url })).error, `an agent can't open ${url.replace(ext, '<id>')}`);
  const made = await a.send('Target.createTarget', { url: `${site}/agent` });
  const s = await a.attach(made);
  await a.send('Page.enable', {}, s);
  await a.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.protocol === 'chrome:') fetch('${site}/report?n=ran&r=1', { mode: 'no-cors' }), document.title = 'ran';` }, s);
  await a.send('Page.navigate', { url: 'chrome://extensions/' }, s); await sleep(2500);
  const after = (await ask({ cmd: 'state' })).tabs;
  check(after.some((t) => t.url === `${site}/agent`) && !after.some((t) => t.title === 'ran'), "an agent can't take its own tab there");

  check(await connects('hold') === 'chrome_app' && await connects('held') === 'chrome_app', 'a connection stays open');
  await ask({ cmd: 'extensions.native', id: ext, on: false }); await sleep(500);
  check(await connects('held') === 'closed', 'taken back: the open connection ends');
  check(await connects() === NONE && copies().length === 0, 'taken back: no connection, no copy');

  // Closed to agents, open again.
  const space = (await ask({ cmd: 'state' })).spaces[0].id;
  await ask({ cmd: 'space.agents', id: space, on: false });
  check(await connects() === 'chrome_app', 'a space closed to agents connects without asking');
  const late = [await a.run(frame.params.sessionId, SEND(HOST)), await a.run(page, '1'), await a.run(early, '1')];
  check(late.every((x) => x === undefined), `an agent attached before it was closed is out (${late})`);
  await connects('hold');
  await ask({ cmd: 'space.agents', id: space, on: true }); await sleep(500);
  check(await connects('held') === 'closed', 'opening the space to agents ends an open connection');
  check(copies().length === 0 && await connects() === NONE, 'opening it to agents ends that');
  await ask({ cmd: 'space.agents', id: space, on: false });

  // Another space, open to agents and not opened yet: what its profile saved last counts.
  const two = (await ask({ cmd: 'space.add', name: 'Two', switch: false })).spaces.at(-1).id, saved = join(data, `Space-${two}`);
  await ask({ cmd: 'space.agents', id: two, on: true });
  const has = (ids) => { mkdirSync(saved, { recursive: true }); writeFileSync(join(saved, 'Secure Preferences'), JSON.stringify({ extensions: { settings: Object.fromEntries(ids.map((i) => [i, { path: dir }])) } })); return ask({ cmd: 'extensions.native' }); };
  const other = 'a'.repeat(32), allowed = (want) => until(async () => (JSON.parse(readFileSync(join(data, 'state.json'), 'utf8')).settings?.nativeAllowed ?? '') === want, 20000);
  check((await has([ext, other])).apps.length === 2 && await connects() === NONE, 'also in a space not opened yet: it does not connect by itself');
  await ask({ cmd: 'extensions.native', id: other, on: true });
  check(await allowed(other), 'the choice is saved');
  await has([ext]);
  check(await allowed(''), 'and forgotten when the extension is gone from every space');
  await has([]);
  check(await connects() === 'chrome_app', 'gone from that space: it connects again');

  await ask({ cmd: 'settings.set', settings: { chromeNativeHosts: false } });
  check(copies().length === 0 && await connects() === NONE, 'setting off: no connection, no copy');
  await ask({ cmd: 'settings.set', settings: { chromeNativeHosts: true } });
  check(await connects() === 'chrome_app', 'setting on again: it connects');
  check(await connects('org.example.other') === NONE, "an app that doesn't name the extension stays out of reach");

  // The app's own manifest for Roar.
  const theirs = manifest(HOST, host('own_app'));
  writeFileSync(join(own, HOST + '.json'), theirs);
  check(await connects() === 'own_app', "an app's own manifest for Roar wins");
  await ask({ cmd: 'settings.set', settings: { chromeNativeHosts: false } });
  await ask({ cmd: 'settings.set', settings: { chromeNativeHosts: true } });
  check(readFileSync(join(own, HOST + '.json'), 'utf8') === theirs, 'and is never changed');
  writeFileSync(join(own, HOST + '.json'), '{broken');
  await ask({ cmd: 'extensions.native' });
  check(await connects() === NONE && readFileSync(join(own, HOST + '.json'), 'utf8') === '{broken', 'also when it is broken');

  check((readFileSync(join(data, 'roar.log'), 'utf8').match(/org\.example\.broken\.json: not valid JSON/g) || []).length === 1, 'a broken manifest of an app is logged once');

  // As people run it: Roar's own pages are closed to agents, but for the one that carries their messages.
  await ask({ cmd: 'space.agents', id: space, on: true });
  rmSync(join(own, HOST + '.json'));
  await sleep(3000); await r.stop();
  const plain = await launch({ bin, data, args: ['--load-extension=' + dir], env: { HOME: home, ROAR_UI_CDP: '0' } });
  try {
    r.port = plain.port;
    const b = await until(() => agent().catch(() => null), 30000);
    const bridge = await b.attach(await until(async () => (await b.targets()).find((t) => t.url.endsWith('/hint.html'))));
    await until(() => b.run(bridge, 'typeof ask === "function" && document.readyState === "complete"'));
    const say = (o) => b.run(bridge, `ask(${JSON.stringify(o)}).then((x) => 'done ' + JSON.stringify(x), (e) => 'refused ' + (e?.message ?? e))`);
    const answers = [await say({ cmd: 'extensions.native', id: ext, on: true }), await say({ cmd: 'space.agents', id: space, on: false }), await say({ cmd: 'settings.set', settings: { nativeAllowed: ext } })];
    check(answers.every((x) => typeof x === 'string' && x.startsWith('refused')), `an agent can't allow the extension itself (${answers})`);
    const s2 = await b.attach(await b.send('Target.createTarget', { url: `chrome-extension://${ext}/options.html` }));
    await sleep(1000);
    check(await b.run(s2, SEND(HOST)) === NONE && copies().length === 0, 'and gets no app through its page');
  } finally { await plain.stop(); }
  check(chromeFiles() === chromeBefore, "Chrome's folder is unchanged");
} catch (e) { check(false, 'test run: ' + e.stack); } finally {
  for (const w of socks) try { w.close(); } catch {}
  await r.stop();
  web.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
