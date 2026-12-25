// Run: node --test backend/work/reviewReports.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseReport, readReportParts } = require('./reviewReports');

const pr = id => `https://devops.example/Org/Proj/_git/Api/pullrequest/${id}`;
const thread = (id, number) => `${pr(id)}?_a=overview&discussionId=${number}`;

const REPORT = `# PR review — 2026-12-17 00:20

## Needs you

| # | PR / thread | Question | Recommendation | Since |
|---|---|---|---|---|
| 1 | [11](${pr(11)}) / [501](${thread(11, 501)}) | Filter by tenant? | Yes | new |

## Important changes

### Logout ends the login on the server

\`Business change\` · [PR 11](${pr(11)})

- **Before:** the old token worked. **Now:** it does not.

## Task #4346 — Workspace check

| PR | Repo | Role | This round |
|---|---|---|---|
| [Check the workspace](${pr(11)}) | REST API | \`Your PR\` | \`Needs you\` 1 |
| [Small fix](${pr(12)}) | DB | \`Your PR\` | \`Nothing to do\` |

### [fix(auth): check the workspace (#4346)](${pr(11)})

\`Your PR\` · REST API · 3 threads

| Thread | Issue | Verdict | Result |
|---|---|---|---|
| [501](${thread(11, 501)}) | No tenant filter | \`Real\` | \`Needs you\` |

#### 501 — workspaces of other tenants (Needs you 1)

\`\`\`
### not a heading inside code
\`\`\`

### [feat(db): no table row](${pr(13)})

\`You review\` · DB · \`OK to merge\`

## Skipped drafts

| PR | Task |
|---|---|
| [Draft](${pr(14)}) | #4373 |
`;

test('a report is cut into one part per PR, with its "This round" cell and the important changes that link it', () => {
  const parts = parseReport(REPORT);
  assert.deepEqual([...parts.keys()].sort(), [11, 12, 13]);

  const own = parts.get(11);
  assert.equal(own.title, 'fix(auth): check the workspace (#4346)');
  assert.equal(own.summary, '`Needs you` 1');
  assert.match(own.markdown, /^`Your PR` · REST API · 3 threads\n/);
  assert.match(own.markdown, /#### 501 — workspaces of other tenants \(Needs you 1\)\n/);
  assert.match(own.markdown, /### not a heading inside code/);
  assert.doesNotMatch(own.markdown, /feat\(db\)/);
  assert.deepEqual(own.changes.map(({ title }) => title), ['Logout ends the login on the server']);
  assert.match(own.changes[0].markdown, /\*\*Before:\*\* the old token worked/);

  // Only a table row: the summary without a part
  assert.deepEqual(parts.get(12), { title: null, summary: '`Nothing to do`', markdown: '', changes: [] });
  // Only a part: the first line of the part is the summary
  assert.equal(parts.get(13).summary, '`You review` · DB · `OK to merge`');
});

test('each PR gets its part from the newest report that has one, and the report time comes from the file name', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'review-reports-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const write = (name, text) => fs.writeFileSync(path.join(folder, name), text);
  write('2026-12-15_2050_pr-review-yours.md', REPORT);
  write('2026-12-17_0020_pr-review-yours.md', `## Task #1 — x\n\n| PR | Repo | Role | This round |\n|---|---|---|---|\n| [x](${pr(12)}) | DB | \`Your PR\` | \`Fixed\` 1 |\n`);
  write('notes.md', `### [other](${pr(11)})\n`);

  const { parts, problems } = readReportParts(folder);
  assert.deepEqual(problems, []);
  assert.deepEqual([parts[12].file, parts[12].summary], ['2026-12-17_0020_pr-review-yours.md', '`Fixed` 1']);
  assert.equal(parts[11].file, '2026-12-15_2050_pr-review-yours.md');
  assert.equal(parts[11].at, new Date(2026, 11, 15, 20, 50).toISOString());
  assert.deepEqual(readReportParts(path.join(folder, 'missing')), { parts: {}, problems: [] });
});
