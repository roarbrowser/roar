// Per-tool hook adapters and installers (mcp/claude-hook.mjs), against a scratch HOME and Roar data
// dir: scripts/test-agent-hook.sh. Never touches the real ~/.claude, ~/.codex, ~/.gemini...
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { hermesPaneCommand } from '../mcp/claude-hook.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOME = mkdtempSync(join(tmpdir(), 'roar-hook-')), DATA = join(HOME, 'data');
const env = { ...process.env, HOME, ROAR_DATA_DIR: DATA, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', COPILOT_HOME: '', TMUX: '' };
delete env.CLAUDE_CONFIG_DIR; delete env.CODEX_HOME; delete env.COPILOT_HOME;
const EXE = join(ROOT, 'mcp/roar-mcp.mjs');
const mcp = (args, input) => execFileSync('node', [EXE, ...args], { env, input: input && JSON.stringify(input), encoding: 'utf8' });
let fail = 0;
const check = (ok, what) => { if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + what); };
const session = (key) => { try { return JSON.parse(readFileSync(join(DATA, 'claude-sessions', key + '.json'), 'utf8')); } catch { return null; } };

// Adapters: each CLI's sample payloads -> the expected session file.
const TR = join(HOME, 't.jsonl');
writeFileSync(TR, '{"type":"user"}\n{"type":"custom-title","customTitle":"old"}\n{"type":"custom-title","customTitle":"Release prep","sessionId":"n1"}\n{"type":"assistant"}\n');
const TRA = join(HOME, 'ta.jsonl'), TRB = join(HOME, 'tb.jsonl');
writeFileSync(TRA, '{"type":"ai-title","aiTitle":"Auto name","sessionId":"n2"}\n{"type":"user","text":"\\"type\\":\\"ai-title\\""}\n{"type":"ai-title","aiTitle":"Auto name two","sessionId":"n2"}\n');
writeFileSync(TRB, '{"type":"custom-title","customTitle":"Mine"}\n{"type":"ai-title","aiTitle":"Auto name two"}\n');
const SAID = join(HOME, 'said.jsonl');
writeFileSync(SAID, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Built `Roar.app`. Tests pass.\n\n```sh\nls\n```\n**Ship it** as 0.31.0? Or wait.' }] } }) + '\n{"type":"system"}\n');
const cases = [
  // /rename: the transcript's last custom-title names the session, and it sticks without a transcript.
  ['claude', [], { session_id: 'n1', cwd: '/w/alpha', hook_event_name: 'Stop', transcript_path: TR }, 'n1', { project: 'Release prep' }],
  ['claude', [], { session_id: 'n1', cwd: '/w/alpha', hook_event_name: 'Stop' }, 'n1', { project: 'Release prep' }],
  // The name Claude Code gave a chat by itself counts too. A /rename beats it.
  ['claude', [], { session_id: 'n2', cwd: '/w/alpha', hook_event_name: 'Stop', transcript_path: TRA }, 'n2', { project: 'Auto name two' }],
  ['claude', [], { session_id: 'n2', cwd: '/w/alpha', hook_event_name: 'Stop', transcript_path: TRB }, 'n2', { project: 'Mine' }],
  ['claude', [], { session_id: 'c1', cwd: '/w/alpha', hook_event_name: 'UserPromptSubmit', prompt: 'fix it' }, 'c1', { tool: 'claude', state: 'working', prompt: 'fix it', project: 'alpha' }],
  ['claude', [], { session_id: 'c1', cwd: '/w/alpha', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/w/alpha/x.c' } }, 'c1', { doing: 'Editing x.c' }],
  ['codex', [], { session_id: 'c1', cwd: '/w/beta', hook_event_name: 'SessionStart', model: 'gpt' }, 'codex-c1', { tool: 'codex', sid: 'c1', state: 'idle', project: 'beta' }],
  ['codex', [], { session_id: 'c1', cwd: '/w/beta', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }, 'codex-c1', { state: 'needs_you', doing: 'Asks to run rm -rf build' }],
  ['codex', [], { session_id: 'c1', cwd: '/w/beta', hook_event_name: 'Stop' }, 'codex-c1', { state: 'idle', doing: 'Done' }],  // Not in tmux: Roar can't reply, so no "waiting for you".
  ['gemini', [], { session_id: 'g1', cwd: '/w/gamma', hook_event_name: 'BeforeAgent', prompt: 'explain' }, 'gemini-g1', { tool: 'gemini', state: 'working', prompt: 'explain' }],
  ['gemini', [], { session_id: 'g1', cwd: '/w/gamma', hook_event_name: 'BeforeTool', tool_name: 'read_file', tool_input: { file_path: '/w/gamma/a.md' } }, 'gemini-g1', { doing: 'Reading a.md' }],
  ['gemini', [], { session_id: 'g1', cwd: '/w/gamma', hook_event_name: 'Notification', notification_type: 'ToolPermission', message: 'Allow shell?' }, 'gemini-g1', { state: 'needs_you', doing: 'Allow shell?' }],
  ['gemini', [], { session_id: 'g1', cwd: '/w/gamma', hook_event_name: 'AfterAgent', prompt_response: 'ok' }, 'gemini-g1', { state: 'idle' }],
  ['qwen', [], { session_id: 'q1', cwd: '/w/delta', hook_event_name: 'Notification', notification_type: 'auth_success', message: 'logged in' }, 'qwen-q1', null],
  ['qwen', [], { session_id: 'q1', cwd: '/w/delta', hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Waiting' }, 'qwen-q1', { tool: 'qwen', state: undefined }],  // An idle notice alone never raises needs-you.
  ['copilot', ['userPromptSubmitted'], { sessionId: 'p1', cwd: '/w/eps', timestamp: 1, prompt: 'add tests' }, 'copilot-p1', { tool: 'copilot', state: 'working', prompt: 'add tests' }],
  ['copilot', ['preToolUse'], { sessionId: 'p1', cwd: '/w/eps', toolName: 'bash', toolArgs: '{"command":"npm test","description":"Run tests"}' }, 'copilot-p1', { doing: 'Run tests' }],
  ['copilot', ['notification'], { sessionId: 'p1', cwd: '/w/eps', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Approve?' }, 'copilot-p1', { state: 'needs_you', doing: 'Approve?' }],
  // OpenCode's plugin sends Claude-shaped events; the session's title names the row, not its server-side folder.
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'SessionStart' }, 'opencode-ses_1', { tool: 'opencode', sid: 'ses_1', state: 'idle', project: 'tmp' }],
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'Title', title: 'Fix the login' }, 'opencode-ses_1', { project: 'Fix the login', state: 'idle' }],
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'PreToolUse', tool_name: 'read', tool_input: { filePath: '/w/a.md' } }, 'opencode-ses_1', { doing: 'Reading a.md', project: 'Fix the login' }],
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Asks to shell: rm x' }, 'opencode-ses_1', { state: 'needs_you', ask: 'Asks to shell: rm x' }],
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'Stop', last_assistant_message: 'All done' }, 'opencode-ses_1', { state: 'idle', reply: 'All done' }],
  // A terminal opening a finished session claims it without restarting the row.
  ['opencode', [], { session_id: 'ses_1', cwd: '/private/tmp', hook_event_name: 'SessionStart' }, 'opencode-ses_1', { state: 'idle', doing: 'Done', reply: 'All done' }],
  // Claude's generic notifications name what they wait on: the pending call, its question, or the last thing said.
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'scripts/release.sh 1.0' } }, 'w1', { pending: 'Approve: scripts/release.sh 1.0' }],
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' }, 'w1', { state: 'needs_you', doing: 'Approve: scripts/release.sh 1.0' }],
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which **background** track?' }] } }, 'w1', { pending: 'Which background track?' }],
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'Notification', message: 'Claude needs your attention' }, 'w1', { doing: 'Which background track?' }],
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'Stop' }, 'w1', { pending: '' }],
  ['claude', [], { session_id: 'w1', cwd: '/w/alpha', hook_event_name: 'Notification', message: 'Claude is waiting for your input', transcript_path: SAID }, 'w1', { doing: 'Ship it as 0.31.0?', ask: 'Ship it as 0.31.0?' }],
  ['claude', [], { session_id: 'w2', cwd: '/w/alpha', hook_event_name: 'Notification', message: 'Claude is waiting for your input' }, 'w2', { tool: 'claude', state: undefined }],  // Idle, no question asked.
  // Scratch folders are named by their first prompt, never their timestamp.
  ['claude', [], { session_id: 's1', cwd: join(DATA, 'scratch/2026-10-16-0900'), hook_event_name: 'SessionStart' }, 's1', { project: 'Scratch' }],
  ['claude', [], { session_id: 's1', cwd: join(DATA, 'scratch/2026-10-16-0900'), hook_event_name: 'UserPromptSubmit', prompt: '  summarise   this page ' }, 's1', { project: 'summarise this page' }],
  ['claude', [], { session_id: 's1', cwd: join(DATA, 'scratch/2026-10-16-0900'), hook_event_name: 'UserPromptSubmit', prompt: 'now shorter' }, 's1', { project: 'summarise this page' }],
  ['codex', [], { session_id: 's2', cwd: join(DATA, 'chats/2026-01-01-0000'), hook_event_name: 'SessionStart' }, 'codex-s2', { project: 'Scratch' }],
];
// In tmux, Roar can type the reply, so an idle session waits for you.
execFileSync('node', [EXE, 'agent-hook', 'codex'], { env: { ...env, TMUX: '/nonexistent/sock,1,0', TMUX_PANE: '%9' }, input: JSON.stringify({ session_id: 't1', cwd: '/w/beta', hook_event_name: 'Stop' }) });
check(session('codex-t1')?.doing === 'Done, waiting for you', 'a session in tmux idles as "Done, waiting for you"');
for (const [tool, extra, payload, key, want] of cases) {
  const out = mcp(['agent-hook', tool, ...extra], payload);
  if (tool === 'gemini' || tool === 'qwen') check(out === '{}', `${tool} prints {} only`);
  const s = session(key);
  if (!want) { check(!s, `${tool} ${payload.hook_event_name} ignored`); continue; }
  check(s && s.id === key && Object.entries(want).every(([k, v]) => s[k] === v), `${tool} ${payload.hook_event_name || extra[0]} -> ${JSON.stringify(want)}${s ? '' : ' (no file)'}`);
}
// Transcripts grow to hundreds of MB and hooks fire on every tool call, several at once: each reads a bounded tail only.
const PROBE = join(HOME, 'probe.cjs'), USED = join(HOME, 'used.json'), MB = 1 << 20;
writeFileSync(PROBE, `const fs = require('node:fs'); let bytes = 0;
const { readFileSync, readSync, writeFileSync } = fs, at = new Map(), open = fs.openSync;
fs.openSync = (p, ...a) => { const fd = open(p, ...a); at.set(fd, String(p)); return fd; };
fs.readFileSync = (p, ...a) => { const r = readFileSync(p, ...a); if (String(p).startsWith(process.env.BIG)) bytes += r.length; return r; };
fs.readSync = (fd, ...a) => { const n = readSync(fd, ...a); if ((at.get(fd) || '').startsWith(process.env.BIG)) bytes += n; return n; };
require('node:module').syncBuiltinESMExports();
process.on('exit', () => writeFileSync(process.env.USED, JSON.stringify({ bytes, rss: process.resourceUsage().maxRSS * 1024 })));`);
const BIG = join(HOME, 'big'), line = (o) => JSON.stringify(o) + '\n';
const filler = (n) => line({ type: 'user', message: 'é漢😀'.repeat(400) }).repeat(Math.ceil(n / 3650));  // Multi-byte, so a tail starts mid-character.
const big = (name, ...parts) => { const f = join(BIG, name + '.jsonl'); writeFileSync(f, parts.join('')); return f; };
const probe = (tool, payload) => {
  execFileSync('node', ['--require', PROBE, EXE, 'agent-hook', tool], { env: { ...env, BIG, USED }, input: JSON.stringify({ cwd: '/w/big', hook_event_name: 'Stop', ...payload }) });
  return { ...JSON.parse(readFileSync(USED, 'utf8')), s: session(tool === 'claude' ? payload.session_id : `${tool}-${payload.session_id}`) };
};
const custom = (customTitle) => line({ type: 'custom-title', customTitle }), auto = (aiTitle) => line({ type: 'ai-title', aiTitle });
const says = (text) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
mkdirSync(BIG);
const idle = probe('claude', { session_id: 'b0' });
const HUGE = big('huge', custom('Old name'), filler(64 * MB), custom('Größe 漢字'), says('Ship it?'), filler(100 * 1024));
for (const [tool, ev, want] of [
  ['claude', { hook_event_name: 'Stop' }, { name: 'Größe 漢字', reply: 'Ship it?' }],
  ['claude', { hook_event_name: 'Notification', message: 'Claude is waiting for your input' }, { ask: 'Ship it?' }],
  ['codex', { hook_event_name: 'Stop' }, {}],
  ['qwen', { hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Waiting' }, { ask: 'Waiting' }],
]) {
  const r = probe(tool, { session_id: 'b1', transcript_path: HUGE, ...ev }), what = `${tool} ${ev.hook_event_name} on a 64 MB transcript`;
  check(Object.entries(want).every(([k, v]) => r.s?.[k] === v), `${what}: right name and words`);
  check(r.bytes > 0 && r.bytes <= 3 * MB, `${what}: reads a bounded tail (${r.bytes} bytes)`);
  check(r.rss - idle.rss < 40 * MB, `${what}: memory stays flat (+${Math.round((r.rss - idle.rss) / MB)} MB)`);
}
// Names older than the tail.
const OLD = big('old', custom('Early name'), filler(4 * MB));
probe('claude', { session_id: 'b2', transcript_path: big('early', custom('Early name')) });
check(probe('claude', { session_id: 'b2', transcript_path: OLD }).s?.name === 'Early name', 'a name older than the tail stays');
const OLDAUTO = big('oldauto', custom('Early name'), filler(4 * MB), auto('Its own name'));
check(probe('claude', { session_id: 'b2', transcript_path: OLDAUTO }).s?.name === 'Early name', "a /rename older than the tail still beats the chat's own name");
check(probe('claude', { session_id: 'b3', transcript_path: OLDAUTO }).s?.name === 'Its own name', "a session first seen late takes the chat's own name");
check(probe('claude', { session_id: 'b3', transcript_path: big('auto2', filler(4 * MB), auto('Newer own name')) }).s?.name === 'Newer own name', "the chat's own name follows its changes");
check(probe('claude', { session_id: 'b3', transcript_path: big('mid', filler(2 * MB), custom('Deeper'), filler(600 * 1024), auto('Newer own name')) }).s?.name === 'Deeper', 'a /rename past the first tail is found by the longer one');
check(probe('claude', { session_id: 'b4', transcript_path: big('oneline', 'é'.repeat(2 * MB)) }).s?.project === 'big', 'one line longer than the tail: no name, no crash');
// A card's chat label (roar-mcp notify_user) reads the same tail, then the name the hook saved.
mkdirSync(join(HOME, 'cfg/projects/-w-big'), { recursive: true });
writeFileSync(join(HOME, 'cfg/projects/-w-big/b2.jsonl'), custom('Early name') + filler(4 * MB));
const label = execFileSync('node', ['--input-type=module', '-e', `import { chatLabel } from ${JSON.stringify(join(ROOT, 'mcp/claude-hook.mjs'))}; process.stdout.write(chatLabel({ CLAUDE_PROJECT_DIR: '/w/big', CLAUDE_CODE_SESSION_ID: 'b2', CLAUDE_CONFIG_DIR: ${JSON.stringify(join(HOME, 'cfg'))} }, ${JSON.stringify(HOME)}));`], { env, encoding: 'utf8' });
check(label === 'Early name', `a card's chat label keeps a name older than the tail (${label})`);
// A tool call opens no transcript at all.
const call = probe('claude', { session_id: 'b2', transcript_path: HUGE, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/w/a.md' } });
check(call.bytes === 0 && call.s?.name === 'Early name' && call.s.doing === 'Reading a.md', `PreToolUse reads no transcript and keeps the name (${call.bytes} bytes)`);

mcp(['claude-hook'], { session_id: 'old1', cwd: '/w/z', hook_event_name: 'Stop' });
check(session('old1')?.tool === 'claude', 'claude-hook alias still writes a Claude session');
mcp(['agent-hook', 'codex'], { session_id: 'c1', hook_event_name: 'SessionEnd' });
check(!session('codex-c1') && session('c1'), 'Codex SessionEnd removes only codex-c1, not Claude c1');
mcp(['agent-hook', 'codex'], { session_id: 'c1', hook_event_name: 'Stop' });
check(!session('codex-c1'), 'a late hook after SessionEnd leaves no row (tombstone)');
mcp(['agent-hook', 'codex'], { session_id: 'c1', hook_event_name: 'SessionStart' });
check(session('codex-c1'), 'a resumed session (SessionStart) comes back');
mcp(['agent-hook', 'nope'], { session_id: 'x', hook_event_name: 'Stop' });
mcp(['agent-hook', 'codex'], { session_id: '../evil', hook_event_name: 'Stop' });
check(readdirSync(join(DATA, 'claude-sessions')).every((f) => !/nope|evil/.test(f)), 'unknown tool and bad ids write nothing');

// Installers.
const st = () => mcp(['agent-hooks', 'status']);
check(/^not installed\nclaude absent\ncodex absent/.test(st()), 'nothing set up: all absent');
for (const d of ['.claude', '.codex', '.gemini', '.qwen', '.copilot', '.config/opencode']) mkdirSync(join(HOME, d), { recursive: true });
// A config folder without the CLI's binary isn't "set up": no hooks warning for it.
if (!['/opt/homebrew/bin/qwen', '/usr/local/bin/qwen'].some(existsSync)) check(st().includes('qwen absent'), 'config folder without the CLI: absent');
mkdirSync(join(HOME, '.local/bin'), { recursive: true });
for (const t of ['claude', 'codex', 'gemini', 'qwen', 'copilot', 'opencode']) writeFileSync(join(HOME, '.local/bin', t), '', { mode: 0o755 });
writeFileSync(join(HOME, '.config/opencode/cli.json'), JSON.stringify({ theme: 'x', plugins: ['their-plugin'] }));
const theirs = { model: 'x', hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'say done' }] }] } };
for (const f of ['.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json', '.qwen/settings.json']) writeFileSync(join(HOME, f), JSON.stringify(theirs));
const before = readFileSync(join(HOME, '.gemini/settings.json'), 'utf8');
const inst = mcp(['agent-hooks', 'install']);
check(/^installed/.test(inst) && ['claude', 'codex', 'gemini', 'qwen', 'copilot', 'opencode'].every((t) => inst.includes(`${t} installed`)), 'install covers every CLI set up');
const ocCli = () => JSON.parse(readFileSync(join(HOME, '.config/opencode/cli.json'), 'utf8'));
const ocDir = join(HOME, '.config/opencode/roar-plugin');
check(ocCli().theme === 'x' && ocCli().plugins.join() === `their-plugin,${ocDir}` && existsSync(join(ocDir, 'tui.js')), 'opencode: plugin listed after theirs, theirs kept');
writeFileSync(join(ocDir, 'tui.js'), 'old');
check(st().includes('opencode outdated'), 'opencode: a plugin from another Roar reads as outdated');
for (const f of ['.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json', '.qwen/settings.json']) {
  const c = JSON.parse(readFileSync(join(HOME, f), 'utf8'));
  check(c.model === 'x' && c.hooks.Stop.some((m) => m.hooks.some((h) => h.command === 'say done')) && existsSync(join(HOME, f + '.roar.bak')), `${f}: merged, theirs kept, .roar.bak`);
}
const gem = JSON.parse(readFileSync(join(HOME, '.gemini/settings.json'), 'utf8'));
check(/agent-hook gemini$/.test(gem.hooks.AfterAgent[0].hooks[0].command) && gem.hooks.BeforeTool[0].matcher === '*', 'gemini hook command + matcher');
const cop = JSON.parse(readFileSync(join(HOME, '.copilot/hooks/roar.json'), 'utf8'));
check(cop.version === 1 && /agent-hook copilot agentStop$/.test(cop.hooks.agentStop[0].bash), 'copilot own hooks file');
mcp(['agent-hooks', 'install']);
const c2 = JSON.parse(readFileSync(join(HOME, '.codex/hooks.json'), 'utf8'));
check(c2.hooks.Stop.length === 2 && c2.hooks.SessionStart.length === 1, 'install twice: no duplicates');
check(ocCli().plugins.length === 2 && st().includes('opencode installed'), 'opencode: install twice lists it once and repairs the file');
check(readFileSync(join(HOME, '.gemini/settings.json.roar.bak'), 'utf8') === before, '.roar.bak is the original');
mcp(['agent-hooks', 'uninstall', 'codex']);
check(st().includes('codex not installed') && st().includes('gemini installed'), 'uninstall one tool only');
mcp(['agent-hooks', 'uninstall']);
for (const f of ['.claude/settings.json', '.codex/hooks.json', '.gemini/settings.json', '.qwen/settings.json'])
  check(JSON.stringify(JSON.parse(readFileSync(join(HOME, f), 'utf8'))) === JSON.stringify(theirs), `${f}: uninstall restores theirs`);
check(!existsSync(join(HOME, '.copilot/hooks/roar.json')), 'copilot file removed');
check(JSON.stringify(ocCli()) === JSON.stringify({ theme: 'x', plugins: ['their-plugin'] }) && !existsSync(ocDir), 'opencode: uninstall leaves only theirs');
writeFileSync(join(HOME, '.qwen/settings.json'), '{bad');
let bad = '';
try { mcp(['agent-hooks', 'install', 'qwen']); } catch (e) { bad = e.stdout; }
check(bad.startsWith('error:') && readFileSync(join(HOME, '.qwen/settings.json'), 'utf8') === '{bad', 'invalid JSON is left alone');
check(/^installed$/m.test(mcp(['claude-hooks', 'install'])), 'claude-hooks still works');
// Hooks pointing at another Roar (moved or deleted) read as outdated until reinstalled.
{
  const f = join(HOME, '.claude/settings.json'), cfg = JSON.parse(readFileSync(f, 'utf8'));
  for (const e of Object.keys(cfg.hooks)) for (const m of cfg.hooks[e]) for (const h of m.hooks) h.command = h.command.replace(/^"[^"]*"/, '"/Old/Roar.app/roar-mcp"');
  writeFileSync(f, JSON.stringify(cfg));
  check(/^claude outdated$/m.test(mcp(['agent-hooks', 'status'])), 'hooks from another Roar are outdated');
  mcp(['agent-hooks', 'install', 'claude']);
  check(/^claude installed$/m.test(mcp(['agent-hooks', 'status'])), 'reinstalling fixes outdated hooks');
}

// claude-ctl tools/new: a stub CLI on PATH, run in a scratch tmux server (never a real CLI).
// PATH comes first, so the stub wins over a real codex in /opt/homebrew/bin.
const BIN = join(HOME, 'bin'), WORK = join(HOME, 'work'), ARGS = join(HOME, 'args.txt');
mkdirSync(BIN); mkdirSync(WORK);
writeFileSync(join(BIN, 'codex'), `#!/bin/sh\nprintf '%s|' "$@" > ${ARGS}\nexec cat\n`, { mode: 0o755 });
const ctlEnv = { ...env, PATH: `${BIN}:/usr/bin:/bin`, TMUX_TMPDIR: HOME };
const ctl = (...a) => execFileSync(process.execPath, [EXE, 'claude-ctl', ...a], { env: ctlEnv, encoding: 'utf8' });
check(ctl('tools').split('\n').includes('codex'), 'tools lists a CLI found on PATH');
let id = '';
try { id = ctl('new', WORK, '-x hi', 'codex'); } catch (e) { id = e.stdout; }
const stub = session(id);
check(/^new-\d+$/.test(id) && stub?.tool === 'codex' && stub.cwd === WORK && stub.term.tmux?.pane, `new ... codex writes a codex stand-in (${id})`);
for (let i = 0; i < 40 && !existsSync(ARGS); i++) execFileSync('sleep', ['0.05']);
check(existsSync(ARGS) && readFileSync(ARGS, 'utf8') === '--|-x hi|', 'codex got `-- <prompt>`');
let unk = '';
try { ctl('new', WORK, '', 'nope'); } catch (e) { unk = e.stdout; }
check(unk === 'error: unknown agent CLI', 'unknown CLI refused');
try { execFileSync('tmux', ['-S', stub.term.tmux.socket, 'kill-server']); } catch {}
// No cmux (Roar dropped it): a `cmux` on PATH that logs each call and fails like one with no app running, the env a
// cmux shell sets, and a session file an older Roar wrote with cmux ids. Nothing reaches cmux and no answer names it.
const CMUXCALLS = join(HOME, 'cmux-calls.txt');
writeFileSync(join(BIN, 'cmux'), `#!/bin/sh\necho "$*" >> ${CMUXCALLS}\necho 'Error: No live cmux socket found.' >&2\nexit 1\n`, { mode: 0o755 });
const cmuxEnv = { ...ctlEnv, CMUX_WORKSPACE_ID: 'workspace:7', CMUX_SURFACE_ID: 'surface:7', CMUX_BUNDLED_CLI_PATH: join(BIN, 'cmux') };
const ctlWith = (e, ...a) => { try { return execFileSync(process.execPath, [EXE, 'claude-ctl', ...a], { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (x) { return x.stdout; } };
writeFileSync(join(DATA, 'claude-sessions', 'cx1.json'), JSON.stringify({ id: 'cx1', sid: 'cx1', tool: 'claude', state: 'idle', term: { cmux: { workspace: 'W', surface: 'S' } } }));
check(ctlWith(cmuxEnv, 'screen', 'cx1') === 'error: no live view for this terminal', 'old cmux session: screen says no live view');
check(ctlWith(cmuxEnv, 'send', 'cx1', 'hi') === 'error: this terminal does not take input from Roar', 'old cmux session: send refused quietly');
check(ctlWith(cmuxEnv, 'quit', 'cx1') === 'error: Roar can only end sessions it can type into (tmux)', 'old cmux session: quit refused quietly');
check(ctlWith(cmuxEnv, 'focus', 'cx1') === 'error: no window known for this session', 'old cmux session: focus finds no window, opens nothing');
check(ctlWith(cmuxEnv, 'rename', 'cx1', 'x') === '', 'old cmux session: rename is a no-op');
check(/^\{/.test(ctlWith(cmuxEnv, 'chat', 'cx1')), 'old cmux session: chat still answers');
const nid = ctlWith(cmuxEnv, 'new', WORK, '', 'codex'), nst = session(nid);
check(/^new-\d+$/.test(nid) && nst?.term?.tmux?.pane && !nst.term.cmux, `new from a cmux shell starts in tmux (${nid})`);
if (nst?.term?.tmux?.socket) try { execFileSync('tmux', ['-S', nst.term.tmux.socket, 'kill-server']); } catch {}
execFileSync(process.execPath, [EXE, 'agent-hook', 'claude'], { env: { ...cmuxEnv, ROAR_DATA_DIR: DATA }, input: JSON.stringify({ session_id: 'cx2', cwd: WORK, hook_event_name: 'SessionStart' }), encoding: 'utf8' });
check(session('cx2') && !session('cx2').term?.cmux && session('cx2').live === false, 'hook in a cmux shell: no cmux ids kept, not typeable');
check(!existsSync(CMUXCALLS), 'cmux was never called');

// hermes: Roar is the browser of the agent box. Listed when Hermes is reachable (local gateway running,
// or a remote connection file); `new` opens its dashboard /chat in the person's space, never front-grabbing.
const henv = { ...ctlEnv, HERMES_HOME: '', XDG_CONFIG_HOME: '' };  // never the real home's Hermes files
const hctl = (...a) => execFileSync(process.execPath, [EXE, 'claude-ctl', ...a], { env: henv, encoding: 'utf8' });
const gstate = (s) => { mkdirSync(join(HOME, '.hermes'), { recursive: true }); writeFileSync(join(HOME, '.hermes', 'gateway_state.json'), JSON.stringify({ gateway_state: s })); };
const conn = (o) => { mkdirSync(join(HOME, 'Library/Application Support/Hermes'), { recursive: true }); writeFileSync(join(HOME, 'Library/Application Support/Hermes', 'connection.json'), JSON.stringify(o)); };
// Either source = connected.
gstate('running'); conn({ mode: 'local' });
check(hctl('tools').split('\n').includes('hermes'), 'tools lists hermes with a running local gateway');
gstate('stopped');
check(!hctl('tools').split('\n').includes('hermes'), 'a stopped gateway does not list hermes');
conn({ mode: 'remote', remote: { url: 'http://192.0.2.7:8642/' } });
check(hctl('tools').split('\n').includes('hermes'), 'tools lists hermes with a remote connection file');
conn({ mode: 'remote' });
check(!hctl('tools').split('\n').includes('hermes'), 'remote without a url is not connected');
rmSync(join(HOME, 'Library/Application Support/Hermes/connection.json'), { force: true });
check(!hctl('tools').split('\n').includes('hermes'), 'nothing set: hermes not listed');
gstate('running');  // connected again for the new tests
// new (tmux here): the pane opens the dashboard; the stand-in tracks the pane.
const OPENLOG = join(HOME, 'openlog.txt');
writeFileSync(join(BIN, 'open'), `#!/bin/sh\necho "$*" >> ${OPENLOG}\n`, { mode: 0o755 });
const opened = () => existsSync(OPENLOG) ? readFileSync(OPENLOG, 'utf8') : '';
const waitOpen = (needle) => { for (let i = 0; i < 60 && !opened().includes(needle); i++) execFileSync('sleep', ['0.05']); return opened().includes(needle); };
const id2 = (() => { try { return hctl('new', WORK, 'in tmux', 'hermes', 'http://127.0.0.1:59999'); } catch (e) { return e.stdout; } })();
const hs2 = session(id2);
check(/^new-\d+$/.test(id2) && hs2?.tool === 'hermes' && hs2?.term?.tmux?.pane && hs2?.term?.tmux?.socket, `new ... hermes (tmux) makes a session stand-in (${id2})`);
check(waitOpen('-g http://127.0.0.1:59999/chat'), 'the tmux pane ran open -g on the dashboard');
// Start with no base: never a dead end. A running local gateway = its default dashboard (9119);
// a set hermesUrl (Roar's state.json) wins; a remote connection = its gateway; nothing = a fix, not a wall.
const id3 = (() => { try { return hctl('new', WORK, 'no base', 'hermes'); } catch (e) { return e.stdout; } })();
check(/^new-\d+$/.test(id3) && waitOpen('-g http://127.0.0.1:9119/chat'), `no base: a running local gateway opens its default dashboard (${id3})`);
writeFileSync(join(DATA, 'state.json'), JSON.stringify({ hermesUrl: 'http://192.0.2.9:9119' }));
const id4 = (() => { try { return hctl('new', WORK, 'set url', 'hermes'); } catch (e) { return e.stdout; } })();
check(/^new-\d+$/.test(id4) && waitOpen('-g http://192.0.2.9:9119/chat'), `the set hermesUrl wins over the local default (${id4})`);
rmSync(join(DATA, 'state.json'), { force: true }); rmSync(join(HOME, '.hermes', 'gateway_state.json'), { force: true });
conn({ mode: 'remote', remote: { url: 'https://hk.example.com:9119' } });
const id5 = (() => { try { return hctl('new', WORK, 'via remote', 'hermes'); } catch (e) { return e.stdout; } })();
check(/^new-\d+$/.test(id5) && waitOpen('-g https://hk.example.com:9119/chat'), `a remote connection opens its gateway (${id5})`);
rmSync(join(HOME, 'Library/Application Support/Hermes/connection.json'), { force: true });
const id6 = (() => { try { return hctl('new', WORK, 'nothing', 'hermes'); } catch (e) { return (e.stdout || 'crashed').trim(); } })();
check(id6 === 'error: Hermes is not connected (start its gateway or set a connection file)', `nothing connected: Start gives the fix, not a wall (${id6})`);
try { execFileSync('tmux', ['-S', join(HOME, 'tmux'), 'kill-server']); } catch {}
// The Hermes pane: a terminal running the hermes CLI when it is installed, else the dashboard as before.
check(hermesPaneCommand('/x/hermes', 'hi there', 'http://h', '/bin/zsh') === "'/x/hermes' 'chat' '-q' 'hi there'", 'hermes pane: a first prompt runs hermes chat -q');
check(hermesPaneCommand('/x/hermes', '', 'http://h', '/bin/zsh') === "'/x/hermes'", 'hermes pane: no prompt runs plain hermes');
check(hermesPaneCommand('', 'hi', 'http://h', '/bin/zsh').startsWith("open -g 'http://h/chat'"), 'hermes pane: no hermes CLI opens the dashboard');
console.log(fail ? `${fail} failure(s)` : 'ok');
process.exit(fail ? 1 : 0);
