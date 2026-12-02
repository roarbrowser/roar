// A tool call that never returns must not hang the agent's session (2026-12-01: wait_for on a page whose renderer
// stopped answering held the tool mutex for 12 minutes, so Hermit's whole chat sat still). The patched ToolHandler
// gives every call a deadline: past it the call answers with an error and the next call runs.
// No browser needed. Usage: node tests/mcp_tool_deadline_test.mjs
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = join(import.meta.dirname, '..', 'mcp/node_modules/chrome-devtools-mcp/build/src');
const { ToolHandler, roarDeadlineMs } = await import(pathToFileURL(join(src, 'ToolHandler.js')).href);
const { Mutex, zod } = await import(pathToFileURL(join(src, 'third_party/index.js')).href);

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

check(roarDeadlineMs('wait_for', { timeout: 30000 }) === 90000, 'a 30 s wait_for gets the 90 s floor');
check(roarDeadlineMs('navigate_page', { timeout: 120000 }) === 180000, 'an asked-for timeout gets 60 s on top');
check(roarDeadlineMs('click', {}) === 90000, 'a call without a timeout gets 90 s');
check(roarDeadlineMs('performance_stop_trace', {}) === 600000, 'traces and audits get 10 min');

const browser = { process: () => ({}), wsEndpoint: () => '' };
const context = {
  browser,
  consumeReconnectNotice: () => false,
  getDevToolsData: async () => undefined,
  getSelectedMcpPageUrl: () => undefined,
};
const tool = (name, handler) => ({ name, description: '', annotations: {}, schema: { timeout: zod.number().optional() }, verifyFilesSchema: {}, handler });
const mutex = new Mutex();
const hung = new ToolHandler(tool('wait_for', () => new Promise(() => {})), {}, async () => context, mutex);
hung.roarDeadline = () => 300;
let ran = false;
const next = new ToolHandler(tool('take_snapshot', async () => { ran = true; }), {}, async () => context, mutex);

const t0 = Date.now();
const first = hung.handle({ timeout: 100 });
const second = next.handle({});
const r1 = await Promise.race([first, new Promise((ok) => setTimeout(() => ok('hung'), 5000))]);
const took = Date.now() - t0;
check(r1 !== 'hung' && r1.isError, `the stuck call answers with an error (${took} ms)`);
check(took >= 250 && took < 2000, 'it answers at the deadline, not before and not long after');
check(/got no answer within/.test(r1?.content?.[0]?.text ?? ''), 'the error says the page did not answer');
const r2 = await Promise.race([second, new Promise((ok) => setTimeout(() => ok('hung'), 5000))]);
check(r2 !== 'hung' && ran, 'the next call gets the mutex and runs');

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
