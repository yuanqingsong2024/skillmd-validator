'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSkill, VALID_EXAMPLE } = require('../app.js');
const { analyzeAgentsMd, securityVerdict } = require('../agents-md.js');

function skill(name = 'sample-skill', description = 'Use when documenting tables.', extra = '') {
  return `---\nname: ${name}\ndescription: ${description}\n${extra ? extra + '\n' : ''}---\n\n# Example\nDescribe a table.`;
}
function errors(text, folder) {
  return validateSkill(text, folder).issues.filter(i => i.level === 'error');
}
function hasError(text, title, folder) {
  assert.ok(errors(text, folder).some(i => i.title.startsWith(title)), title);
}

test('the shipped valid example passes and reports metadata size', () => {
  const result = validateSkill(VALID_EXAMPLE, 'pdf-table-extractor');
  assert.deepEqual(result.issues, []);
  assert.equal(result.stats.approxTokens, Math.ceil((result.stats.nameChars + result.stats.descriptionChars) / 4));
  const estimate = result.passes.find(p => p.startsWith('Metadata size estimated at'));
  assert.match(estimate, /not actual session usage, quota or billing/);
  assert.match(estimate, /Codex CLI 0\.176\.0\+ omits descriptions/);
});
test('frontmatter and required fields', () => {
  hasError('# Example', 'No YAML frontmatter');
  hasError('---\nname: sample-skill\ndescription: Use when documenting tables.', 'Frontmatter is not closed');
  hasError('---\ndescription: Use when documenting tables.\n---\n# Example', 'Missing required field: name');
  hasError(skill('sample-skill', '""'), 'Missing required field: description');
  hasError(skill('sample-skill', '"  "'), 'Missing required field: description');
});
test('name and parent folder requirements', () => {
  assert.equal(errors(skill('a'.repeat(64))).length, 0);
  for (const name of ['a'.repeat(65), 'Uppercase', 'one_two', '-sample', 'sample-', 'sample--skill']) {
    hasError(skill(name), 'Invalid skill name');
  }
  assert.equal(errors(skill(), '/example/sample-skill/').length, 0);
  assert.equal(errors(skill(), 'C:\\example\\sample-skill').length, 0);
  hasError(skill(), 'Folder name does not match', 'wrong-folder');
});
test('description maximum length is inclusive', () => {
  assert.equal(errors(skill('sample-skill', 'x'.repeat(1024))).length, 0);
  hasError(skill('sample-skill', 'x'.repeat(1025)), 'description is too long');
});
test('optional compatibility may be omitted but must be nonempty and at most 500 chars if provided', () => {
  assert.equal(errors(skill()).length, 0);
  assert.equal(errors(skill('sample-skill', 'Use when documenting tables.', 'compatibility: x')).length, 0);
  assert.equal(errors(skill('sample-skill', 'Use when documenting tables.', 'compatibility: ' + 'x'.repeat(500))).length, 0);
  for (const val of ['""', '"  "', '']) {
    hasError(skill('sample-skill', 'Use when documenting tables.', 'compatibility: ' + val), 'compatibility field is empty');
  }
  hasError(skill('sample-skill', 'Use when documenting tables.', 'compatibility: ' + 'x'.repeat(501)), 'compatibility is too long');
});
test('simple metadata and folded description, CRLF and BOM remain supported', () => {
  const source = '\uFEFF---\r\nname: sample-skill\r\ndescription: >\r\n  Document tables.\r\n  Use when reviewing tables.\r\nmetadata:\r\n  author: example\r\n---\r\n# Example';
  const result = validateSkill(source, 'sample-skill');
  assert.equal(result.issues.filter(i => i.level === 'error').length, 0);
  assert.equal(result.fields.description.value, 'Document tables. Use when reviewing tables.');
  assert.ok(result.passes.some(p => p.includes('key-value map')));
});

test('AGENTS and CLAUDE lint plain Markdown as guidance, not mandatory frontmatter', () => {
  const text = '# Project\n\n## Commands\nRun `npm test`.\n\n## Conventions\nFormat using `npm run lint`.\n';
  for (const kind of ['agents', 'claude']) {
    const result = analyzeAgentsMd(text, kind);
    assert.equal(result.fileType, kind === 'claude' ? 'CLAUDE.md' : 'AGENTS.md');
    assert.deepEqual(result.issues, []);
    assert.equal(securityVerdict(result.issues).level, 'clean');
  }
});
test('AGENTS missing structure and commands gives actionable warnings', () => {
  const result = analyzeAgentsMd('# Project\n\nConventions.', 'agents');
  assert.ok(result.issues.some(i => i.severity === 'warning' && i.category === 'structure'));
  assert.ok(result.issues.some(i => i.severity === 'warning' && i.category === 'commands'));
});
