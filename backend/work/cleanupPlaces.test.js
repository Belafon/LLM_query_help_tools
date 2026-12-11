// Run: node --test backend/work/cleanupPlaces.test.js
// Which folders may be deleted at all. Everything that is deleted here was made by the test itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWorld, git, write, commitFile } = require('./cleanupTestRepos');
const { NotDeletedError, removeCopy, removeFolder } = require('./cleanupRemove');
const { findPlaceProblem, scanFolder } = require('./cleanupFolders');

const BRANCH = 'fix/#4001-x';
const exists = folder => fs.existsSync(folder);
const copiesOf = items => items.filter(item => item.kind === 'copy');

function createTaskWithCopy(t, worldOptions) {
  const world = createWorld(t, worldOptions);
  world.addTask(4001);
  return { world, copy: world.addCopy('4001-api', BRANCH) };
}

test('paths that lead to another place are never offered or deleted', async t => {
  const { world, copy } = createTaskWithCopy(t);
  const outside = `${world.root}/outside`;
  git(world.main, 'worktree', 'add', '--quiet', '-b', 'fix/#4001-outside', `${outside}/4001-far`, 'origin/main');
  fs.symlinkSync(outside, `${world.wt}/jump`, 'junction');
  fs.symlinkSync(`${outside}/4001-far`, `${world.wt}/4001-link`, 'junction');
  fs.symlinkSync(outside, `${world.wt}/4001-flow`, 'junction');
  const items = await world.items();
  assert.deepEqual(items.filter(item => item.kind !== 'branch').map(item => item.path), [copy]);
  const branch = items.find(item => item.branch === 'fix/#4001-outside');
  assert.deepEqual([branch.isBlocked, branch.findings], [true, [`It is checked out in ${outside}/4001-far`]]);

  const rules = { config: world.config, isLossConfirmed: true, linkedSubmodules: [] };
  const wrongPlaces = [`${world.wt}/jump/4001-far`, `${world.wt}/4001-link`, `${outside}/4001-far`, `${world.wt}/../outside/4001-far`, world.wt, world.main, `${world.root}/desk1`];
  for (const folder of wrongPlaces) {
    await assert.rejects(removeCopy({ path: folder, commonFolder: `${world.main}/.git` }, rules), NotDeletedError, folder);
    await assert.rejects(removeFolder(folder, world.config), NotDeletedError, folder);
  }
  assert.ok(exists(`${outside}/4001-far/a.txt`) && exists(`${world.main}/a.txt`) && exists(`${copy}/a.txt`));
});

test('a main clone, a desktop folder and a copy in a desktop are never offered', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  const clone = world.clone(`${world.wt}/4001-clone`);
  git(clone, 'checkout', '--quiet', '-b', BRANCH);
  git(world.main, 'worktree', 'add', '--quiet', '-b', 'fix/#4001-a', `${world.root}/desk1/4001-api`);
  // A desktop inside the folder for copies
  const config = { ...world.config, desktops: [...world.config.desktops, { number: 3, folder: `${world.wt}/4001-desk` }] };
  write(`${world.root}/cockpit/project/workspace.json`, JSON.stringify(config));
  git(world.main, 'worktree', 'add', '--quiet', '-b', 'fix/#4001-b', `${world.wt}/4001-desk/api`);
  git(world.main, 'worktree', 'add', '--quiet', '-b', 'fix/#4001-c', `${world.wt}/other`);

  const items = await world.items();
  assert.deepEqual(copiesOf(items).map(item => item.path), [`${world.wt}/other`]);
  assert.deepEqual(items.filter(item => item.kind === 'branch').map(item => `${item.branch} ${item.isBlocked}`).sort(),
    ['fix/#4001-a true', 'fix/#4001-b true', 'fix/#4001-c false', `${BRANCH} true`]);
  assert.equal(await findPlaceProblem(clone, config), 'It is a main clone');
  assert.equal(await findPlaceProblem(`${world.wt}/4001-desk/api`, config), 'It belongs to a desktop');
  await assert.rejects(removeFolder(clone, config), NotDeletedError);
  const [result] = await world.remove([`${'0'.repeat(16)}.${'0'.repeat(16)}`]);
  assert.deepEqual([result.result, result.reason], ['skipped', 'It is not among the items of this task any more']);
});

test('a copy whose folder is gone, next to one of another task', async t => {
  const { world, copy } = createTaskWithCopy(t, { hasSubmodule: true });
  const other = world.addCopy('4002-api', 'fix/#4002-y');
  commitFile(`${other}/src/Lib`, 'only-here.txt');
  for (const folder of [copy, other]) fs.rmSync(folder, { recursive: true, maxRetries: 5 });
  const items = await world.items();
  const [item, branch] = items;
  assert.deepEqual([item.kind, branch.kind, items.length, item.isTicked, item.isBlocked, item.findings.length], ['copy', 'branch', 2, false, false, 1]);
  assert.match(item.findings[0], /^Its folder is gone/);
  const results = await world.remove([item.id, branch.id], [item.id]);
  assert.deepEqual(results.map(result => [result.result, result.reason]), [['deleted', ''], ['deleted', '']]);
  const registered = git(world.main, 'worktree', 'list');
  assert.ok(registered.includes('4002-api') && !registered.includes('4001-api'));
  assert.ok(exists(`${world.main}/.git/worktrees/4002-api/modules/src/Lib`), 'the only place with the commit of the other task');
});

test('a locked copy, one with an unfinished merge, and one that was moved without git', async t => {
  const { world, copy } = createTaskWithCopy(t);
  git(world.main, 'worktree', 'lock', copy);
  assert.deepEqual(copiesOf(await world.items())[0].findings, ['The copy is locked with "git worktree lock"']);
  git(world.main, 'worktree', 'unlock', copy);

  const otherCommit = git(copy, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD~1', '-m', 'Other');
  git(copy, 'merge', '--quiet', '--no-commit', '--no-ff', otherCommit);
  assert.deepEqual(copiesOf(await world.items())[0].findings, ['A merge is not finished']);
  git(copy, 'merge', '--abort');

  const moved = `${world.wt}/4001-moved`;
  fs.renameSync(copy, moved);
  const items = copiesOf(await world.items());
  assert.deepEqual(items.map(item => item.isBlocked), [true, true]);
  assert.match(items.find(item => item.path === copy).findings[0], /^It was moved to .*4001-moved/);
  const ids = items.map(item => item.id);
  assert.deepEqual((await world.remove(ids, ids)).map(item => item.result), ['skipped', 'skipped']);
  assert.equal(git(moved, 'rev-parse', '--abbrev-ref', 'HEAD'), BRANCH);
});

test('a broken copy and another repo inside a copy are blocked', async t => {
  const { world, copy } = createTaskWithCopy(t);
  git(world.root, 'clone', '--quiet', world.servers.lib, `${copy}/bin/own-clone`);
  write(`${world.wt}/4001-broken/.git`, 'gitdir: Q:/gone\n');
  const items = copiesOf(await world.items());
  const findingAt = folder => items.find(item => item.path === folder).findings[0];
  assert.deepEqual(items.map(item => item.isBlocked), [true, true]);
  assert.match(findingAt(copy), /^There is another repo in it: .*own-clone/);
  assert.match(findingAt(`${world.wt}/4001-broken`), /^Git cannot read this copy/);
});

test('a copy whose files another copy uses through a link', async t => {
  const { world, copy } = createTaskWithCopy(t);
  write(`${copy}/node_modules/x/index.js`);
  const other = `${world.wt}/other-web/src/app`;
  fs.mkdirSync(other, { recursive: true });
  fs.symlinkSync(`${copy}/node_modules`, `${other}/node_modules`, 'junction');
  const [item] = copiesOf(await world.items());
  assert.equal(item.isTicked, false);
  assert.match(item.findings[0], /^Other folders use files in it through a link: .*other-web.*node_modules$/);
});

test('when git refuses, the links are put back', async t => {
  const { world, copy } = createTaskWithCopy(t);
  write(`${world.root}/shared/index.js`);
  fs.symlinkSync(`${world.root}/shared`, `${copy}/node_modules`, 'junction');
  // As if this file came after the last check
  write(`${copy}/late.txt`);
  const rules = { config: world.config, isLossConfirmed: false, linkedSubmodules: [] };
  await assert.rejects(removeCopy({ path: copy, commonFolder: `${world.main}/.git` }, rules), /Git did not delete it/);
  assert.ok(exists(`${copy}/late.txt`) && exists(`${copy}/node_modules/index.js`));
});

test('the folder of the flow', async t => {
  const world = createWorld(t);
  world.addTask(4001);
  const flow = `${world.wt}/4001-flow`;
  write(`${flow}/plan.md`);
  write(`${world.root}/shared/keep.txt`);
  fs.symlinkSync(`${world.root}/shared`, `${flow}/link`, 'junction');
  write(`${world.wt}/4002-flow/plan.md`);
  const items = await world.items();
  const [item] = items;
  assert.deepEqual([items.length, item.kind, item.path, item.isTicked, item.findings],
    [1, 'folder', flow, false, ['Plans and reviews of this task: 1 file, not in git']]);
  assert.equal((await world.remove([item.id]))[0].result, 'skipped');
  assert.equal((await world.remove([item.id], [item.id]))[0].result, 'deleted');
  assert.deepEqual([exists(flow), exists(`${world.wt}/4002-flow/plan.md`), exists(`${world.root}/shared/keep.txt`)], [false, true, true]);
});

test('links are listed and never followed', async t => {
  const world = createWorld(t);
  const folder = `${world.root}/loop`;
  write(`${folder}/a/file.txt`, '12345');
  fs.symlinkSync(folder, `${folder}/a/up`, 'junction');
  const { files, links } = await scanFolder(folder);
  assert.deepEqual([files.length, links], [1, [path.join(folder, 'a', 'up')]]);
  assert.equal((await scanFolder(folder, { isMeasured: true })).sizeBytes, 5);
});
