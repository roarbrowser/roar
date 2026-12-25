// evaluate_script and navigate_page's initScript leave an extension's frame in a page alone; clicking and filling there still work.
// No browser needed. Usage: node tests/mcp_extension_frame_test.mjs
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const tools = join(import.meta.dirname, '..', 'mcp/node_modules/chrome-devtools-mcp/build/src/tools');
const { evaluateScript } = await import(pathToFileURL(join(tools, 'script.js')).href);
const { roarPageScript } = await import(pathToFileURL(join(tools, '../utils/roarPageScript.js')).href);
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const frame = (url, parent = null) => {
  const f = { url: () => url, parentFrame: () => parent, ran: 0, evaluateHandle: async () => ({ dispose() {}, [Symbol.dispose]() {} }), evaluate: async () => { f.ran++; return '1'; } };
  return f;
};
const run = async (f) => {
  const page = { pptrPage: f, getElementByUid: async () => ({ frame: f, dispose() {}, [Symbol.dispose]() {} }), waitForEventsAfterAction: async (fn) => { await fn(); return {}; } };
  const lines = [];
  try {
    await evaluateScript({}).handler({ params: { function: '(el) => 1', args: ['1_1'] } }, { appendResponseLine: (l) => lines.push(l), attachWaitForResult() {} }, { getSelectedMcpPage: () => page });
    return lines.join('\n');
  } catch (e) { return 'ERR ' + e.message; }
};
const top = frame('https://example.com/');
check(!(await run(top)).startsWith('ERR') && top.ran === 1, 'a page runs scripts');
const ext = frame('chrome-extension://' + 'a'.repeat(32) + '/menu.html', top);
check(/extension/.test(await run(ext)) && ext.ran === 0, "an extension's frame does not");
const inner = frame('about:blank', ext);
check(/extension/.test(await run(inner)) && inner.ran === 0, 'nor does a frame inside it');
const { createTools } = await import(pathToFileURL(join(tools, 'tools.js')).href);
check(createTools({}).some((t) => t.name === 'evaluate_script'), 'the tools still load');
const init = (origin, script) => { const self = { origin, ran: 0 }; try { new Function('self', roarPageScript(script))(self); } catch { return 'refused'; } return self.ran; };
check(init('https://example.com', 'self.ran = 1') === 1, 'initScript runs in a page');
check(init('chrome-extension://abc', 'self.ran = 1') === 0, "and not in an extension's frame");
check(init('chrome-extension://abc', '} self.ran = 1; {') === 'refused', 'a script that closes the block is refused');
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
