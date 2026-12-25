// Roar has no password manager or autofill of its own (Controller::CheckFill, DisablePasswordManager in
// src/controller.cc). Headless scratch Roars, made-up entries only:
// - a new space saves and fills nothing, Chromium's pages for it lead to Roar's settings, passkeys and typing work;
// - a data dir that still holds a password, an address and a card (OLD=<an older Roar's binary> makes one, as a person
//   could): nothing is deleted, one card counts them, the pages stay open and the password still fills until the person
//   deletes the entries. Then the pages close too;
// - the older Roar still opens that data dir with its entries.
// Usage: [OLD=<Roar binary>] node tests/fill_gone_test.mjs <Roar binary>
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpAuth } from './cdp_auth.mjs';

const BIN = process.argv[2], OLD = process.env.OLD;
const TMP = realpathSync(mkdtempSync(join(tmpdir(), 'roar-fill-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, cur = '', roar;
cdpAuth(() => cur);
const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) failed++; return ok; };
const web = createServer((q, r) => {
  r.setHeader('content-type', 'text/html');
  r.end(q.url.startsWith('/in') ? '<title>in</title>ok' : `<title>login</title><form action="/in" method="post">
    <input id="u" name="username" autocomplete="username${q.url.includes('passkey') ? ' webauthn' : ''}"><input id="p" name="password" type="password" autocomplete="current-password"><button>go</button></form>
    <form action="/in" method="post"><input id="n" name="name" autocomplete="name"><input id="c" name="cc" autocomplete="cc-number"><button>go</button></form>`);
}).listen(0, '127.0.0.1');
await new Promise((r) => web.once('listening', r));
const SITE = `http://localhost:${web.address().port}`;

async function session(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl), wait = new Map(); let id = 0;
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m); wait.delete(m.id); };
  const send = (method, params = {}) => Promise.race([new Promise((ok) => { wait.set(++id, ok); ws.send(JSON.stringify({ id, method, params })); }), sleep(15000).then(() => ({ error: { message: method + ' timed out' } }))]);
  const ev = async (expression) => { const r = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })).result; return r?.exceptionDetails ? 'ERR ' + (r.exceptionDetails.exception?.description || '').split('\n')[0] : r?.result?.value; };
  return { send, ev, close: () => ws.close() };
}
const once = async (t, js) => { const s = await session(t); try { return await s.ev(js); } finally { s.close(); } };
async function until(fn, n = 60) { for (let i = 0; i < n; i++) { try { const v = await fn(); if (v) return v; } catch {} await sleep(400); } }
async function start(bin, dir) {
  cur = dir;
  const port = await new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = String(s.address().port); s.close(() => ok(p)); }); });
  const p = roar = spawn(bin, ['--headless=new', '--noerrdialogs'], { env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: dir }, stdio: 'ignore' });
  p.done = new Promise((r) => p.once('exit', r));
  p.list = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const sb = await until(async () => { const t = (await p.list()).find((x) => x.url.startsWith('roar://ui/sidebar.html')); return t && (await once(t, "typeof ask=='function'&&document.readyState=='complete'")) === true && t; }, 100);
  p.ask = async (m) => { const v = await once(sb, `ask(${JSON.stringify(m)}).then((r)=>JSON.stringify(r))`); try { return JSON.parse(v); } catch { return v; } };
  p.state = () => p.ask({ cmd: 'state' });
  p.page = (pre, n) => until(async () => (await p.list()).find((t) => t.type === 'page' && t.url.startsWith(pre)), n);
  p.open = async (url, pre = url, n = 20) => { await p.ask({ cmd: 'open', text: url, newTab: true }); return p.page(pre, n); };
  p.closeAll = async () => { for (const t of (await p.state()).tabs) await p.ask({ cmd: 'tab.close', id: t.id }); await sleep(800); };
  await p.ask({ cmd: 'settings.set', settings: { onboarded: true } });
  return p;
}
const quit = async () => { roar.ask({ cmd: 'run', id: 'quit' }).catch(() => {}); await Promise.race([roar.done, sleep(12000)]); if (roar.exitCode === null) roar.kill(); await roar.done; await sleep(500); };
const stateFile = (dir) => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
const count = async (what) => {  // Asked of Chromium's own pages, which must be open.
  if (what === 'passwords') return once(await roar.open('chrome://password-manager/passwords'), 'chrome.passwordsPrivate.getSavedPasswordList().then((l) => l.length)');
  return once(await roar.open('chrome://settings/payments', 'chrome://settings'), 'Promise.all([chrome.autofillPrivate.getCreditCardList(), chrome.autofillPrivate.getAddressList()]).then((l) => l.map((x) => x.length).join())');
};
// Clicks into the user field as a person would: Chromium shows a saved password to the page only after that.
async function login(path = '/login') {
  const s = await session(await roar.open(SITE + path));
  await sleep(2000);
  for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: 60, y: 20, button: 'left', clickCount: 1 });
  await sleep(800);
  return s;
}
const closed = async (url) => { await roar.closeAll(); await roar.ask({ cmd: 'open', text: url, newTab: true }); return !!(await until(async () => { const tabs = (await roar.state()).tabs; return tabs.some((t) => t.url.startsWith('roar://ui/settings.html')) && !tabs.some((t) => t.url.startsWith(url)); }, 20)); };
const PAGES = ['chrome://password-manager/passwords', 'chrome://password-manager/settings', 'chrome://settings/autofill', 'chrome://settings/payments', 'chrome://settings/contactInfo'];

try {
  // A new data dir, with a second space.
  const fresh = join(TMP, 'fresh');
  roar = await start(BIN, fresh);
  await roar.ask({ cmd: 'space.add', name: 'Work' });
  check(!!(await until(() => { const s = stateFile(fresh).spaces; return s.length === 2 && s[1].fillGone && s[0].fillNone && !s[0].fillGone; }, 100)), 'new: a new space is closed, the first one waits for a second look');
  await quit(); roar = await start(BIN, fresh);
  check(!!(await until(() => stateFile(fresh).spaces.every((x) => x.fillGone), 100)), 'new: both closed after the second start');
  check(!(await roar.state()).alerts?.some((a) => /Take your saved/.test(a.title)), 'new: no card');
  const open = []; for (const u of PAGES) if (!(await closed(u))) open.push(u);
  check(!open.length, 'new: Chromium’s password, address and card pages lead to Roar’s settings ' + open);
  await roar.closeAll();
  const st = await roar.open('chrome://settings/passkeys', 'chrome://settings'); await sleep(1500);
  check((await roar.state()).tabs.some((t) => t.url.startsWith('chrome://settings/passkeys')), 'new: the passkeys page still opens');
  const on = await once(st, `Promise.all(['credentials_enable_service','credentials_enable_autosignin','profile.password_manager_leak_detection','autofill.profile_enabled','autofill.credit_card_enabled'].map((k)=>chrome.settingsPrivate.getPref(k).then((p)=>p.value))).then((l)=>l.join())`);
  check(on === 'false,false,false,false,false', 'new: saving, sign-in, leak check, addresses and cards are off: ' + on);
  await once(st, `history.pushState({}, '', '/payments'), 1`);
  check(!!(await until(async () => !(await roar.state()).tabs.some((t) => t.url.startsWith('chrome://settings/')), 20)), 'new: and can’t be reached from inside Chromium’s settings');
  let s = await login('/login?passkey');
  await s.send('Input.insertText', { text: 'made-up' });
  await s.ev('p.focus()'); await s.send('Input.insertText', { text: 'made-up-pw' });
  check((await s.ev('JSON.stringify([u.value, p.value, u.autocomplete, p.autocomplete])')) === '["made-up","made-up-pw","username webauthn","current-password"]', 'typing into a sign-in form works, its autocomplete attributes are the page’s');
  const suggest = await s.ev('PublicKeyCredential.isConditionalMediationAvailable()');  // Compared with OLD below.
  // A passkey, with a DevTools virtual security key.
  await s.send('WebAuthn.enable');
  await s.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const b = 'crypto.getRandomValues(new Uint8Array(32))';
  check((await s.ev(`navigator.credentials.create({publicKey:{challenge:${b},rp:{name:'t'},user:{id:${b},name:'made-up',displayName:'m'},pubKeyCredParams:[{type:'public-key',alg:-7}],authenticatorSelection:{residentKey:'required'}}}).then((c)=>c.type)`)) === 'public-key', 'a passkey is made on a security key');
  check((await s.ev(`navigator.credentials.get({publicKey:{challenge:${b}}}).then((c)=>c.type)`)) === 'public-key', 'and signs in');
  await s.ev(`navigator.credentials.store(new PasswordCredential({id:'made-up',password:'made-up-pw'})).then(()=>1,()=>1)`);
  await s.ev(`document.forms[0].querySelector('button').click()`); s.close(); await sleep(2000);
  s = await login(); check((await s.ev('u.value + p.value')) === '', 'nothing filled on the next visit');
  await s.ev(`n.value='Made Up';c.value='4111111111111111';document.forms[1].querySelector('button').click()`); s.close(); await sleep(1500);
  await quit();
  if (process.platform === 'darwin') {
    const { execFileSync } = await import('node:child_process');
    const rows = ['Login Data:logins', 'Web Data:autofill', 'Web Data:credit_cards', 'Web Data:addresses'].map((x) => { const [f, t] = x.split(':'); return execFileSync('/usr/bin/sqlite3', ['-readonly', join(fresh, 'Default', f), `select count(*) from ${t}`], { encoding: 'utf8' }).trim(); }).join();
    check(rows === '0,0,0,0', 'nothing saved on disk (passwords, form history, cards, addresses): ' + rows);
  }

  if (!OLD) console.log('skip  a data dir from an older Roar (OLD=)');
  else {
    const dir = join(TMP, 'old');
    roar = await start(OLD, dir);
    const pm = await roar.open('chrome://password-manager/passwords');
    await once(pm, `chrome.passwordsPrivate.addPassword({url:'${SITE}/login',username:'made-up',password:'made-up-pw',note:'',useAccountStore:false})`);
    const pay = await roar.open('chrome://settings/payments', 'chrome://settings');
    await once(pay, `Promise.all(['autofill.profile_enabled','autofill.credit_card_enabled'].map((k)=>chrome.settingsPrivate.setPref(k,true))).then(()=>new Promise((r)=>setTimeout(r,1000)))`);
    await once(pay, `chrome.autofillPrivate.saveCreditCard({cardNumber:'4111111111111111',expirationMonth:'12',expirationYear:'2031',name:'Made Up'}),chrome.autofillPrivate.saveAddress({fields:[{type:'NAME_FULL',value:'Made Up'},{type:'ADDRESS_HOME_COUNTRY',value:'US'},{type:'ADDRESS_HOME_STREET_ADDRESS',value:'1 Made Up St'},{type:'ADDRESS_HOME_CITY',value:'Town'},{type:'ADDRESS_HOME_ZIP',value:'06000'}]}),new Promise((r)=>setTimeout(r,2500))`);
    check((await count('passwords')) === 1 && (await count('forms')) === '1,1', 'old: holds a password, a card and an address');
    s = await login('/login?passkey'); const was = await s.ev('PublicKeyCredential.isConditionalMediationAvailable()'); s.close();
    check(was === suggest, `passkey suggestions in sign-in fields: as before (${was}, now ${suggest})`);
    await quit();

    roar = await start(BIN, dir);
    const card = await until(async () => (await roar.state()).alerts?.find((a) => /Take your saved passwords/.test(a.title)), 100);
    check(!!card && /1 password and 2 addresses and cards/.test(card.body), 'upgrade: one card counts them: ' + card?.body);
    const sp = (await roar.state()).spaces[0];
    check(sp.savedPasswords === 1 && sp.savedForms === 2 && !stateFile(dir).spaces[0].fillGone, 'upgrade: Settings shows them, the pages stay open');
    s = await login(); check((await s.ev('u.value + "/" + p.value')) === 'made-up/made-up-pw', 'upgrade: the saved password still fills until the person removes it'); s.close();
    await roar.ask({ cmd: 'fill.open', space: 0, forms: true });
    check((await count('passwords')) === 1 && (await count('forms')) === '1,1', 'upgrade: all of it is there to see and copy');
    await roar.ask({ cmd: 'agent.answer', id: card?.id, choice: 'Later' }); await sleep(1500);
    await quit();
    const back = join(TMP, 'back'); cpSync(dir, back, { recursive: true });
    // Marked empty by mistake (a store that failed to load): asking for the page brings the entries back.
    const wrong = join(TMP, 'wrong'); cpSync(dir, wrong, { recursive: true });
    const j = stateFile(wrong); j.spaces[0].fillGone = true; j.spaces[0].fillTold = false; writeFileSync(join(wrong, 'state.json'), JSON.stringify(j));
    roar = await start(BIN, wrong); await roar.ask({ cmd: 'open', text: 'chrome://password-manager/passwords', newTab: true });
    check(!!(await until(async () => (await roar.state()).alerts?.some((a) => /Take your saved passwords/.test(a.title)), 60)) && (await count('passwords')) === 1, 'closed by mistake: asking for the page finds the entries and opens it again');
    await quit();
    roar = await start(OLD, back); check((await count('passwords')) === 1, 'going back: the older Roar still has the password');
    s = await login(); check((await s.ev('p.value')) === 'made-up-pw', 'going back: and fills it'); s.close(); await quit();

    // The person deletes them on Chromium's own pages.
    roar = await start(BIN, dir); await until(async () => (await roar.state()).spaces[0].savedPasswords === 1, 100);
    check(!(await roar.state()).alerts?.some((a) => /Take your saved/.test(a.title)), 'the card shows once; Settings keeps the way there');
    const pg = await roar.open('chrome://password-manager/passwords');
    await once(pg, `chrome.passwordsPrivate.getSavedPasswordList().then((l)=>l.forEach((x)=>chrome.passwordsPrivate.removeCredential(x.id,'DEVICE'))).then(()=>new Promise((r)=>setTimeout(r,1500)))`);
    await roar.ask({ cmd: 'fill.open', space: 0, forms: true });
    const f = await roar.page('chrome://settings'); await sleep(2000);
    await once(f, `(async()=>{const a=chrome.autofillPrivate;for(const c of await a.getCreditCardList())a.removePaymentsEntity(c.guid);for(const c of await a.getAddressList())a.removeAddress(c.guid);await new Promise((r)=>setTimeout(r,1500))})()`);
    await quit();
    roar = await start(BIN, dir); await until(() => stateFile(dir).spaces[0].fillNone, 100); await quit();
    roar = await start(BIN, dir);
    check(!!(await until(() => stateFile(dir).spaces[0].fillGone, 100)), 'after deleting: two starts later the pages are closed');
    check(await closed('chrome://password-manager/passwords'), 'after deleting: they lead to Roar’s settings');
    s = await login(); check((await s.ev('u.value + p.value')) === '', 'after deleting: nothing fills'); s.close(); await quit();
  }
} catch (e) { check(false, e.stack); }
if (roar?.exitCode === null) { roar.kill(); await Promise.race([roar.done, sleep(5000)]); }
web.close();
if (process.env.KEEP) console.log('kept ' + TMP); else rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
