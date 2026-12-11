// Run: node --test backend/work/copyStates.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readCopyStates, parseStatus, describeState } = require('./copyStates');

test('the state names everything that would be lost, with correct plurals', () => {
  assert.deepEqual(describeState({ changed: 0, untracked: 0, localCommits: 0 }), { state: 'Nothing unsaved', isClean: true });
  assert.deepEqual(describeState({ changed: 1, untracked: 1, localCommits: 1 }), { state: '1 changed file, 1 file not in git, 1 commit only on this PC', isClean: false });
  assert.deepEqual(describeState({ changed: 3, untracked: 0, localCommits: 2 }), { state: '3 changed files, 2 commits only on this PC', isClean: false });
});

test('a branch is pushed only when its own branch on the server has all commits', () => {
  const status = (upstream, ahead) => parseStatus([`# branch.oid abc`, '# branch.head fix/1', ...(upstream ? [`# branch.upstream ${upstream}`, `# branch.ab +${ahead} -5`] : []), '1 .M N... a.txt', '? # b.txt', ''].join('\0'));
  assert.deepEqual(status('origin/fix/1', 0), { changed: 1, untracked: 1, isPushed: true });
  assert.equal(status('origin/fix/1', 2).isPushed, false);
  assert.equal(status('origin/main', 0).isPushed, false);
  assert.equal(status(null).isPushed, false);
});

test('real copies: clean, with changes, with commits that were never pushed, and broken', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-states-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (folder, ...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
  const [server, copy] = [path.join(root, 'server'), path.join(root, 'copy')];
  fs.mkdirSync(server);
  fs.mkdirSync(copy);
  git(server, 'init', '-q', '--bare');
  git(copy, 'init', '-q', '-b', 'main');
  git(copy, 'remote', 'add', 'origin', server);
  fs.writeFileSync(path.join(copy, 'a.txt'), 'a');
  git(copy, 'add', '.');
  git(copy, 'commit', '-q', '-m', 'first');
  git(copy, 'push', '-q', '-u', 'origin', 'main');

  const stateOf = async folder => (await readCopyStates([{ path: folder, submodules: [] }])).get(folder);
  assert.deepEqual(await stateOf(copy), { state: 'Nothing unsaved', isClean: true });

  git(copy, 'switch', '-q', '-c', 'fix/1001');
  assert.equal((await stateOf(copy)).state, 'Nothing unsaved');
  fs.writeFileSync(path.join(copy, 'b.txt'), 'b');
  git(copy, 'add', '.');
  git(copy, 'commit', '-q', '-m', 'second');
  fs.writeFileSync(path.join(copy, 'a.txt'), 'changed');
  fs.mkdirSync(path.join(copy, 'new'));
  fs.writeFileSync(path.join(copy, 'new', 'c.txt'), 'c');
  fs.writeFileSync(path.join(copy, 'new', 'd.txt'), 'd');
  assert.equal((await stateOf(copy)).state, '1 changed file, 2 files not in git, 1 commit only on this PC');

  assert.deepEqual(await stateOf(path.join(root, 'missing')), { state: 'Git cannot read this copy', isClean: false });
});
