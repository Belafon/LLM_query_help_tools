// Copies with submodules, which can have commits of their own. Everything that is deleted here was made by the test itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const repoCommands = require('./cleanupGit');
const { removeCopy } = require('./cleanupRemove');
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
  assert.deepEqual(item.findings, ['1 changed file: src/Lib', '1 commit not found on the server in src/Lib',
    '1 older commit only in the history of this copy in src/Lib']);
});

test('commits that only the history of a submodule still has are found', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  const lib = `${copy}/src/Lib`;
  const start = git(lib, 'rev-parse', 'HEAD');
  commitFile(lib, 'one.txt');
  commitFile(lib, 'two.txt');
  git(lib, 'checkout', '--quiet', '--detach', start);
  const item = only(await world.items(), 'copy');
  assert.deepEqual([item.isTicked, item.isBlocked, item.findings], [false, false, ['2 older commits only in the history of this copy in src/Lib']]);
  assert.equal((await world.remove([item.id]))[0].result, 'skipped');
  assert.deepEqual(outcomes(await world.remove([item.id], [item.id])), [['copy', 'deleted', '']]);
});

// Git always refuses such a copy at first, and with "--force" it deletes everything without looking
test('a file that appears while git is asked is not lost, and the links are there again', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  write(`${world.root}/shared/package.json`);
  fs.mkdirSync(`${copy}/node_modules`);
  fs.symlinkSync(`${world.root}/shared`, `${copy}/node_modules/shared`, 'junction');
  const { removeWorktree } = repoCommands;
  const calls = [];
  t.mock.method(repoCommands, 'removeWorktree', async (commonFolder, folder, options = {}) => {
    calls.push(Boolean(options.isForced));
    write(`${copy}/src/Lib/late.txt`);
    return removeWorktree(commonFolder, folder, options);
  });
  const item = only(await world.items(), 'copy');
  assert.equal(item.isTicked, true);
  assert.deepEqual(outcomes(await world.remove([item.id])), [['copy', 'skipped', 'Something in this copy changed just now. Check everything again']]);
  assert.deepEqual(calls, [false]);
  assert.ok(exists(`${copy}/src/Lib/late.txt`));
  assert.ok(exists(`${copy}/node_modules/shared/package.json`));
});

test('when the user confirmed a loss, only that is lost', async t => {
  const { world, copy } = createFinishedTask(t, { hasSubmodule: true });
  const lib = `${copy}/src/Lib`;
  write(`${lib}/confirmed.txt`);
  let changeAfterCheck = () => {};
  const cleanup = world.createCleanup({ remove: { copy: (...args) => { changeAfterCheck(); return removeCopy(...args); } } });
  const remove = async () => {
    const { id } = only(await world.items(), 'copy');
    return (await cleanup.removeItems('project', '4001', { ids: [id], confirmLoss: [id] })).items[0].result;
  };
  for (const change of [
    () => write(`${copy}/late.txt`),
    () => write(`${copy}/.env`),
    () => write(`${lib}/confirmed.txt`, 'more text\n'),
    () => commitFile(lib, 'committed.txt'),
    () => git(lib, 'branch', 'new-branch'),
    () => { commitFile(lib, 'left.txt'); git(lib, 'checkout', '--quiet', '--detach', 'HEAD~1'); }
  ]) {
    changeAfterCheck = change;
    assert.equal(await remove(), 'skipped', String(change));
    assert.ok(exists(`${lib}/confirmed.txt`));
  }
  changeAfterCheck = () => {};
  assert.equal(await remove(), 'deleted');
  assert.equal(exists(copy), false);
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
