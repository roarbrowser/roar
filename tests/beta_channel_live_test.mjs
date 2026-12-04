#!/usr/bin/env node
// Settings > Get beta updates against a real Sparkle check: a local feed with a stable item (98.0.0) and a
// sparkle:channel "beta" item (99.0.0). Off, Sparkle must offer 98.0.0; on, 99.0.0. Headless scratch instances
// (ROAR_SPARKLE_TEST=1 turns the updater on there and makes Check for Updates a silent probe).
// Also checks state.json saves the switch as "betaUpdates":true, which Windows reads before CEF starts.
//   node tests/beta_channel_live_test.mjs build/src/Release/Roar.app
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cdpClient, freePort, sleep, until } from './lib/cdp-probe.mjs';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'roar-beta-')));
// Sparkle keeps its state (last check, a downloaded update waiting to install) per bundle id, shared with an
// installed Roar, and resumes a pending update instead of reading the feed. So run a copy with its own id.
const app = join(dir, 'Roar.app');
execFileSync('ditto', [process.argv[2] || 'build/src/Release/Roar.app', app]);
execFileSync('plutil', ['-replace', 'CFBundleIdentifier', '-string', 'com.roarbrowser.roar.channeltest', join(app, 'Contents/Info.plist')]);
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' });
const bin = join(app, 'Contents/MacOS/Roar');
const item = (v, build, beta) => `    <item>
      <title>${v}</title>
      <pubDate>Mon, 07 Dec 2026 14:00:00 +0000</pubDate>${beta ? '\n      <sparkle:channel>beta</sparkle:channel>' : ''}
      <sparkle:version>${build}</sparkle:version>
      <sparkle:shortVersionString>${v}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
      <enclosure url="https://example.invalid/Roar-${v}.dmg" type="application/octet-stream" sparkle:edSignature="AAAA" length="1"/>
    </item>`;
const feed = join(dir, 'appcast.xml');
writeFileSync(feed, `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Roar</title>
${item('98.0.0', 980000, false)}
${item('99.0.0', 990000, true)}
  </channel>
</rss>
`);

// Sparkle fetches feeds over http(s) only; ATS lets plain http reach an IP address.
const server = createServer((req, res) => { res.setHeader('Content-Type', 'application/xml'); res.end(readFileSync(feed)); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const feedUrl = `http://127.0.0.1:${server.address().port}/appcast.xml`;

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`); if (!ok) failed = 1; };

async function run(beta) {
  const data = realpathSync(mkdtempSync(join(dir, 'data-')));
  const port = String(await freePort());
  const proc = spawn(bin, ['--headless=new', '--noerrdialogs'], {
    env: { ...process.env, ROAR_UI_CDP: '1', ROAR_CDP_PORT: port, ROAR_DATA_DIR: data, ROAR_SPARKLE_TEST: '1', ROAR_SPARKLE_FEED: feedUrl },
    stdio: ['ignore', 'ignore', 'pipe'], detached: true,
  });
  let err = '';
  proc.stderr.on('data', (d) => { err += d; });
  const cdp = cdpClient({ port, data });
  try {
    if (!await until(() => cdp.sidebar(`typeof ask === 'function'`), 45000)) throw new Error('sidebar never came up');
    await cdp.sidebar(`ask({cmd:'settings.set', settings:{betaUpdates:${beta}}})`);
    const st = await cdp.sidebar(`ask({cmd:'state'}).then((j) => (typeof j === 'string' ? JSON.parse(j) : j).settings.betaUpdates)`);
    check(`beta ${beta ? 'on' : 'off'}: state reports betaUpdates ${st}`, st === beta);
    await cdp.sidebar(`ask({cmd:'run',id:'checkUpdates'})`);
    const found = await until(async () => /sparkle: (found update \S+|no update)/.exec(err)?.[1], 45000);
    check(`beta ${beta ? 'on' : 'off'}: Sparkle offers ${found}`, found === `found update ${beta ? '99.0.0' : '98.0.0'}`);
  } finally {
    try { await cdp.sidebar(`ask({cmd:'run',id:'quit'})`, 2000); } catch {}
    for (let i = 0; i < 20 && proc.exitCode === null; i++) await sleep(500);
    try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
    await sleep(500);
  }
  let saved = '';
  try { saved = readFileSync(join(data, 'state.json'), 'utf8'); } catch {}
  check(`beta ${beta ? 'on' : 'off'}: state.json has "betaUpdates":${beta}`, saved.includes(`"betaUpdates":${beta}`));
  if (process.env.DEBUG || !/sparkle: /.test(err)) console.log(err.split('\n').filter((l) => /[Ss]parkle|SU|appcast|feed/.test(l)).slice(-20).join('\n'));
}

try {
  await run(false);
  await run(true);
} finally {
  server.close();
  try { execFileSync('defaults', ['delete', 'com.roarbrowser.roar.channeltest'], { stdio: 'ignore' }); } catch {}
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed);
