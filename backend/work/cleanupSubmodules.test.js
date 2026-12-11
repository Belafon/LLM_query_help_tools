// Copies with submodules, which can have commits of their own. Everything that is deleted here was made by the test itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createFinishedTask, commitFile, copyAt, exists, git, only, outcomes, write } = require('./cleanupTestRepos');

test('a copy with a clean submodule is deleted', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  const item = only(await world.items(), 'copy');
  assert.deepEqual([item.isTicked, item.findings], [true, []]);
  assert.deepEqual(outcomes(await world.remove([item.id])), [['copy', 'deleted', '']]);
  assert.equal(exists(copy), false);
  assert.ok(exists(`${world.main}/src/Lib/lib.txt`));
  assert.equal(git(world.main, 'status', '--porcelain'), '');
});

test('commits, branches, stashes and files in a submodule are found', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  const lib = `${copy}/src/Lib`;
  const start = git(lib, 'rev-parse', 'HEAD');
  commitFile(lib, 'lost.txt');
  git(lib, 'branch', 'other');
  git(lib, 'checkout', '--quiet', '--detach', start);
  // The copy looks clean now. The commit is only on a branch that nobody sees.
  let item = only(await world.items(), 'copy');
  assert.deepEqual(item.findings, ['1 commit not found on the server in src/Lib']);

  write(`${lib}/lib.txt`, 'changed\n');
  git(lib, 'stash');
  write(`${lib}/new.txt`);
  item = only(await world.items(), 'copy');
  assert.deepEqual(item.findings, ['1 file not in git in src/Lib: new.txt', '1 commit not found on the server in src/Lib', '1 stash in src/Lib']);
  assert.equal((await world.remove([item.id]))[0].result, 'skipped');
  assert.ok(exists(`${lib}/new.txt`));

  // A detached commit in the submodule, which the copy shows as a change too
  fs.rmSync(`${lib}/new.txt`);
  git(lib, 'branch', '-D', 'other');
  git(lib, 'stash', 'drop');
  commitFile(lib, 'detached.txt');
  item = only(await world.items(), 'copy');
  assert.deepEqual(item.findings, ['1 changed file: src/Lib', '1 commit not found on the server in src/Lib']);
});

test('a submodule that is linked to the main clone, and one that other copies were made from', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  const linked = world.addCopy('4001-linked', 'fix/#4001-linked');
  git(linked, 'submodule', '--quiet', 'deinit', '--force', 'src/Lib');
  fs.rmSync(`${world.main}/.git/worktrees/4001-linked/modules`, { recursive: true });
  git(`${world.main}/src/Lib`, 'worktree', 'add', '--quiet', '-b', 'fix/#4001-lib', `${linked}/src/Lib`);

  const items = await world.items();
  const libBranch = items.find(item => item.repo === 'Lib');
  assert.deepEqual([libBranch.branch, libBranch.path, libBranch.isBlocked, libBranch.onlyAfter],
    ['fix/#4001-lib', `${world.main}/src/Lib`, false, [copyAt(items, linked).id]]);
  assert.deepEqual(outcomes(await world.remove([libBranch.id, copyAt(items, linked).id])), [['copy', 'deleted', ''], ['branch', 'deleted', '']]);
  assert.equal(git(`${world.main}/src/Lib`, 'worktree', 'list').split('\n').length, 1);

  git(`${copy}/src/Lib`, 'worktree', 'add', '--quiet', '--detach', `${world.wt}/lib-copy`);
  const item = copyAt(await world.items(), copy);
  assert.deepEqual([item.isBlocked, item.findings], [true, [`Other repo copies were made from its submodule: ${world.wt}/lib-copy`]]);
  assert.equal((await world.remove([item.id], [item.id]))[0].result, 'skipped');
  assert.equal(git(`${world.wt}/lib-copy`, 'status', '--porcelain'), '');
});
