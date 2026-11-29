// Settings > Spaces "Open links from other apps in": the rows of the list and the settings.spaceRules text they
// are saved as, which MatchSpaceRule (src/space_rules.h) reads: one "<site> <space name>" per line, first match wins.
// Test: scripts/test-space-rules-ui.sh.

// Text to rows, in order. Blank lines and "#" comments are skipped as the matcher skips them; a site with no space
// stays as a row (the matcher ignores it) so Settings can show it.
const spaceRulesParse = (text) => String(text || '').split('\n').map((line) => line.trim()).filter((line) => line && line[0] !== '#')
  .map((line) => { const m = line.match(/^(\S+)\s*(.*)$/); return { site: m[1], space: m[2].trim() }; });

// Rows to text. A row without a usable site (none, or one with a space inside) isn't saved: it would match nothing
// or read as another site and space.
const spaceRulesText = (rows) => rows.filter((r) => /^\S+$/.test(r.site.trim())).map((r) => (r.site.trim() + ' ' + r.space.trim()).trim()).join('\n');

// What a typed site becomes: no spaces at the ends, no "https://" (the matcher sees host and path only).
const spaceRulesSite = (site) => String(site || '').trim().replace(/^https?:\/\//i, '');

// The space a rule's name picks, compared without case like Controller::OpenLink; undefined when none has it.
const spaceRulesSpace = (spaces, name) => spaces.find((sp) => sp.name.toLowerCase() === String(name || '').toLowerCase());

// What is wrong with a row, for the line under it; "" when nothing is.
const spaceRulesProblem = (row, spaces) => {
  if (!row.site.trim()) return 'Enter a site, such as github.com/acme.';
  if (/\s/.test(row.site.trim())) return 'A site can’t contain spaces.';
  if (!row.space.trim()) return 'Pick a space.';
  if (!spaceRulesSpace(spaces, row.space)) return 'This space was deleted. Pick another or remove the rule.';
  return '';
};

if (typeof module === 'object') module.exports = { spaceRulesParse, spaceRulesText, spaceRulesSite, spaceRulesSpace, spaceRulesProblem };
