// Run: node --test "backend/work/cleanup*.test.js"
// Everything that is deleted here was made by the test itself, see cleanupTestRepos.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { removeCopy } = require('./cleanupRemove');
const { BRANCH, createFinishedTask, createWorld, commitFile, copyAt, exists, git, only, outcomes, write } = require('./cleanupTestRepos');

test('a copy whose branch was merged by squash is deleted with its branch', async t => {
  const { world, copy, commit } = createFinishedTask(t);
  const before = git(world.main, 'rev-parse', 'HEAD');
  const items = await world.items();
  const [copyItem, branchItem] = [only(items, 'copy'), only(items, 'branch')];
  assert.deepEqual([copyItem.repo, copyItem.path, copyItem.branch, copyItem.isTicked, copyItem.findings, copyItem.notes],
    ['Api', copy, BRANCH, true, [], ['PR 71 is merged']]);
  assert.deepEqual([branchItem.path, branchItem.isTicked, branchItem.onlyAfter], [world.main, true, [copyItem.id]]);
  assert.ok((await world.measure(copyItem.id)).sizeBytes > 0);

  // The branch is named first, but its copy has to go first
  assert.deepEqual(outcomes(await world.remove([branchItem.id, copyItem.id])), [['copy', 'deleted', ''], ['branch', 'deleted', '']]);
  assert.equal(exists(copy), false);
  assert.deepEqual(world.branchesOf(world.main), ['main']);
  assert.equal(git(world.main, 'rev-parse', 'HEAD'), before);
  assert.deepEqual(await world.items(), []);

  const log = world.readLog();
  assert.deepEqual(log.map(line => [line.task, line.kind, line.result, line.branch, line.commit]),
    [['4001', 'copy', 'deleted', BRANCH, commit], ['4001', 'branch', 'deleted', BRANCH, commit]]);
  git(world.main, 'branch', log[1].branch, log[1].commit);
  assert.equal(git(world.main, 'show', `${BRANCH}:work.txt`), 'work.txt');
});

test('a commit made after the merge is not safe, and a branch stays while its copy uses it', async t => {
  const { world, copy } = createFinishedTask(t);
  const late = commitFile(copy, 'late.txt');
  const items = await world.items();
  assert.deepEqual(items.map(item => [item.kind, item.isTicked, item.isBlocked, item.findings]), [
    ['copy', false, false, ['1 commit not found on the server']], ['branch', false, false, ['1 commit not found on the server']]
  ]);
  const [copyId, branchId] = items.map(item => item.id);
  assert.deepEqual((await world.remove([copyId, branchId])).map(item => item.result), ['skipped', 'skipped']);
  assert.deepEqual(outcomes(await world.remove([branchId], [branchId])), [['branch', 'skipped', `It is checked out in ${copy}`]]);
  assert.deepEqual(outcomes(await world.remove([copyId], [copyId])), [['copy', 'deleted', '']]);
  assert.equal(git(world.main, 'rev-parse', BRANCH), late, 'the commit is still on the branch');
});

test('commits are only safe when the server still has them', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  const copy = world.addCopy('4001-api', BRANCH);
  commitFile(copy, 'work.txt');
  git(copy, 'push', '--quiet', 'origin', `HEAD:refs/heads/${BRANCH}`);
  git(world.main, 'fetch', '--quiet');
  assert.equal(only(await world.items(), 'copy').isTicked, true);

  // Somebody deletes the branch on the server. This PC still remembers it as origin/fix/...
  git(world.servers.api, 'branch', '-D', BRANCH);
  assert.ok(git(world.main, 'rev-parse', `origin/${BRANCH}`));
  assert.deepEqual(only(await world.items(), 'copy').findings, ['1 commit not found on the server']);
});

test('the target branch is trusted when it moved on, and an unknown server is not', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  world.addCopy('4001-api', BRANCH);
  const first = `${world.root}/first/api-repo`;
  commitFile(first, 'newer.txt');
  git(first, 'push', '--quiet', 'origin', 'main');
  assert.deepEqual((await world.items()).map(item => item.isTicked), [true, true]);
  git(world.main, 'remote', 'set-url', 'origin', 'https://elsewhere.example/P/_git/api-repo');
  assert.match(only(await world.items(), 'copy').findings[0], /^DevOps does not know the server of this repo/);
});

test('a commit that only a detached HEAD has', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  const copy = world.addCopy('4001-check', null);
  assert.equal(only(await world.items(), 'copy').isTicked, true);
  const commit = commitFile(copy, 'nobody-has-this.txt');
  const item = only(await world.items(), 'copy');
  assert.deepEqual([item.branch, item.isTicked, item.findings], ['', false, ['1 commit not found on the server']]);
  assert.equal((await world.remove([item.id]))[0].result, 'skipped');
  assert.equal(git(copy, 'rev-parse', 'HEAD'), commit);
  assert.equal((await world.remove([item.id], [item.id]))[0].result, 'deleted');
  assert.equal(world.readLog().pop().commit, commit);
});

test('commits that only the history of the copy still has', async t => {
  const { world, copy } = createFinishedTask(t);
  const findingsOf = async () => only(await world.items(), 'copy').findings;
  // Every change of a commit leaves the older one behind
  commitFile(copy, 'fixed.txt');
  git(copy, 'reset', '--quiet', '--hard', 'HEAD~1');
  const older = ['1 older commit only in the history of this copy'];
  assert.deepEqual(await findingsOf(), older);

  // A commit on another local branch is not lost with the copy
  git(copy, 'branch', 'other', 'HEAD@{1}');
  assert.deepEqual(await findingsOf(), []);
  git(copy, 'branch', '-D', 'other');

  const { id } = only(await world.items(), 'copy');
  assert.deepEqual(outcomes(await world.remove([id])), [['copy', 'skipped', `Not confirmed: ${older[0]}`]]);
  fs.rmSync(copy, { recursive: true });
  assert.deepEqual((await findingsOf()).slice(1), older);
});

test('an ignored file that appears after the check is not lost', async t => {
  const { world, copy } = createFinishedTask(t);
  const cleanup = world.createCleanup({ remove: { copy: (...args) => { write(`${copy}/.env`); return removeCopy(...args); } } });
  const { id } = only(await world.items(), 'copy');
  assert.equal((await cleanup.removeItems('project', '4001', { ids: [id] })).items[0].result, 'skipped');
  assert.ok(exists(`${copy}/.env`));
});

test('a stash made in the copy', async t => {
  const { world, copy } = createFinishedTask(t);
  write(`${copy}/a.txt`, 'stashed\n');
  git(copy, 'stash');
  const items = await world.items();
  assert.deepEqual(items.map(item => item.findings), Array(2).fill(['1 stash made here. It stays in the main clone']));
  const ids = items.map(item => item.id);
  assert.deepEqual((await world.remove(ids, ids)).map(item => item.result), ['deleted', 'deleted']);
  assert.match(git(world.main, 'stash', 'show', '-p'), /\+stashed/);
});

test('the same branch in two clones, and twice in one clone', async t => {
  const { world, copy, commit } = createFinishedTask(t);
  const clone2 = world.clone(`${world.root}/desk2/api`);
  const copy2 = world.addCopy('4001-second', BRANCH, { clone: clone2 });
  const copy3 = `${world.wt}/third`;
  git(world.main, 'worktree', 'add', '--quiet', '--force', copy3, BRANCH);
  const items = await world.items();
  assert.deepEqual(items.filter(item => item.kind === 'copy').map(item => item.path).sort(), [copy, copy2, copy3].sort());
  const branches = items.filter(item => item.kind === 'branch');
  assert.deepEqual(branches.map(item => [item.path, item.onlyAfter.length]).sort(), [[world.main, 2], [clone2, 1]].sort());

  const firstBranch = branches.find(item => item.path === world.main);
  assert.deepEqual(outcomes(await world.remove([firstBranch.id, copyAt(items, copy).id])),
    [['copy', 'deleted', ''], ['branch', 'skipped', `It is checked out in ${copy3}`]]);
  assert.equal(git(copy3, 'rev-parse', 'HEAD'), commit);
  assert.ok(world.branchesOf(clone2).includes(BRANCH));
});

test('when it is not offered, nothing can be deleted either', async t => {
  const { world, copy } = createFinishedTask(t);
  const ids = (await world.items()).map(item => item.id);
  const [task] = world.workItems;
  const unchanged = { fields: task.fields, relations: task.relations };
  const reasonWith = async change => {
    Object.assign(task, change);
    const { isOffered, reason, items } = await world.list();
    assert.deepEqual([isOffered, items], [false, []]);
    assert.deepEqual((await world.remove(ids, ids)).map(item => [item.result, item.reason]), ids.map(() => ['skipped', reason]));
    Object.assign(task, unchanged);
    return reason;
  };
  const withField = (name, value) => ({ fields: { ...task.fields, [name]: value } });
  assert.equal(await reasonWith({ ...withField('System.State', 'Active'), relations: [] }), 'The task is not finished and has no finished PR');
  assert.equal(await reasonWith(withField('System.AssignedTo', { id: 'somebody else' })), 'This task is not assigned to you');
  assert.equal((await world.list('4999')).reason, 'DevOps does not know this task');
  world.addPullRequest(73, 'feature/#4001-more', 'active', null);
  assert.equal(await reasonWith({}), 'PR 73 is still open');
  assert.ok(exists(copy));
});

test('branch first, folder name second, and other open tasks are named', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  world.openItems = [{ id: 4005 }];
  world.addCopy('4001-web', 'fix/#4002-y');
  const byName = world.addCopy('r0101-4001', 'review');
  const both = world.addCopy('both', 'fix/#4001-with-4005');
  world.addCopy('14001-x', null);
  const items = await world.items();
  assert.deepEqual(items.filter(item => item.kind === 'copy').map(item => item.path).sort(), [both, byName].sort());
  assert.deepEqual(copyAt(items, both).findings, ['It also belongs to #4005']);
  assert.equal(only(items, 'branch').branch, 'fix/#4001-with-4005');
});

test('one clean-up at a time, and only with valid ids', async t => {
  const { world, copy } = createFinishedTask(t);
  const item = only(await world.items(), 'copy');
  for (const [ids, confirmLoss] of [[[]], [[copy]], [[item.id], 'all'], [item.id]]) {
    await assert.rejects(world.remove(ids, confirmLoss), /Choose what to delete/);
  }
  const first = world.remove([item.id]);
  await assert.rejects(world.remove([item.id]), error => error.status === 409);
  assert.equal((await first)[0].result, 'deleted');
});
