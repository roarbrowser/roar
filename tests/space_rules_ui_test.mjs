// Settings > Spaces link rules as rows (resources/ui/space-rules.js): text to rows and back keeps every rule and its
// order, and the saved text routes links as the old text did through MatchSpaceRule (src/space_rules.h, compiled here).
// scripts/test-space-rules-ui.sh. No CEF.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { spaceRulesParse, spaceRulesText, spaceRulesSite, spaceRulesSpace, spaceRulesProblem } = createRequire(import.meta.url)(join(root, 'resources/ui/space-rules.js'));
let fail = 0;
const check = (ok, what) => { if (!ok) fail++; console.log((ok ? 'ok   ' : 'FAIL ') + what); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Path, domain and pattern rules, a multi-word space, in an order where the first match matters.
const text = 'github.com/acme Work\nfigma.com Design Team\n*.atlassian.net Work\ngithub.com Me';
const rows = spaceRulesParse(text);
check(same(rows, [{ site: 'github.com/acme', space: 'Work' }, { site: 'figma.com', space: 'Design Team' }, { site: '*.atlassian.net', space: 'Work' }, { site: 'github.com', space: 'Me' }]),
  'text to rows: path, domain, pattern, multi-word space, in order');
check(spaceRulesText(rows) === text, 'rows to text gives the same text');
check(same(spaceRulesParse(spaceRulesText(rows)), rows), 'and back to the same rows');
const moved = [rows[3], rows[0], rows[1], rows[2]];
check(spaceRulesText(moved) === 'github.com Me\ngithub.com/acme Work\nfigma.com Design Team\n*.atlassian.net Work', 'a moved row moves its line');

// Text typed by hand into the old box: comments, blank lines, extra spaces, CRLF, a trailing newline, a site alone.
const messy = '# work\r\n  github.com/acme   Work  \r\n\r\nfigma.com\tDesign Team\nmail.*\n*.atlassian.net Work\n';
const mrows = spaceRulesParse(messy);
check(same(mrows.map((r) => r.site), ['github.com/acme', 'figma.com', 'mail.*', '*.atlassian.net']), 'old text: comments and blank lines skipped, every rule kept in order');
check(mrows[2].space === '' && mrows[1].space === 'Design Team', 'a site alone has no space; tabs and extra spaces trimmed');
check(spaceRulesText(mrows) === 'github.com/acme Work\nfigma.com Design Team\nmail.*\n*.atlassian.net Work', 'saved back one rule per line');

// Rows that can't be saved stay out of the text.
check(spaceRulesText([{ site: '', space: 'Work' }, { site: ' ', space: 'Work' }, { site: 'git hub.com', space: 'Work' }, { site: 'a.com', space: 'Work' }]) === 'a.com Work', 'rows without a usable site are not saved');
check(spaceRulesText([]) === '' && same(spaceRulesParse(''), []) && same(spaceRulesParse(undefined), []), 'no rules: empty text');

// Typed sites and problems.
check(spaceRulesSite('  https://github.com/acme ') === 'github.com/acme' && spaceRulesSite('HTTP://x.com') === 'x.com', 'a typed https:// is dropped');
const spaces = [{ id: 0, name: 'Me' }, { id: 2, name: 'Work' }, { id: 3, name: 'EOAO' }];
check(spaceRulesSpace(spaces, 'work')?.id === 2 && !spaceRulesSpace(spaces, 'Old'), 'space names match without case, like OpenLink');
check(spaceRulesProblem({ site: 'a.com', space: 'Work' }, spaces) === '', 'a good row has no problem');
check(/Enter a site/.test(spaceRulesProblem({ site: '', space: 'Work' }, spaces)), 'empty site is flagged');
check(/spaces/.test(spaceRulesProblem({ site: 'a b', space: 'Work' }, spaces)), 'a site with a space is flagged');
check(/Pick a space/.test(spaceRulesProblem({ site: 'a.com', space: '' }, spaces)), 'no space is flagged');
check(/deleted/.test(spaceRulesProblem({ site: 'a.com', space: 'Old' }, spaces)), 'a deleted space is flagged');

// Routing: the old text and the saved rows pick the same space for every link (needs a C++ compiler).
const tmp = mkdtempSync(join(tmpdir(), 'roar-lr-'));
try {
  writeFileSync(join(tmp, 'm.cc'), '#include "space_rules.h"\n#include <cstdio>\n#include <fstream>\n#include <sstream>\nint main(int c, char** v) { std::ifstream f(v[1]); std::stringstream b; b << f.rdbuf();\n'
    + '  for (int i = 2; i < c; i++) std::printf("%s\\n", roar::MatchSpaceRule(b.str(), v[i]).c_str()); }\n');
  execFileSync('c++', ['-std=c++17', '-I' + join(root, 'src'), join(tmp, 'm.cc'), '-o', join(tmp, 'm')]);
  const urls = ['https://github.com/acme/repo', 'https://github.com/other', 'https://www.figma.com/file/1', 'https://foo.atlassian.net/x', 'https://mail.google.com/', 'https://example.com/'];
  const route = (t) => { writeFileSync(join(tmp, 'r'), t); return execFileSync(join(tmp, 'm'), [join(tmp, 'r'), ...urls], { encoding: 'utf8' }); };
  check(route(text) === route(spaceRulesText(spaceRulesParse(text))), 'saved rows route like the text: ' + route(text).trim().split('\n').join(' | '));
  check(route(messy) === route(spaceRulesText(spaceRulesParse(messy))), 'and like the hand-typed old text');
  check(route(spaceRulesText(moved)).split('\n')[0] === 'Me', 'order still decides: github.com Me first wins for github.com/acme');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(fail ? `${fail} failing` : 'all passed');
process.exit(fail ? 1 : 0);
