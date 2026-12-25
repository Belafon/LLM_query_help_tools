// Files that would be lost, and who uses the folder. Everything that is deleted here was made by the test itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { createFinishedTask, createWorld, commitFile, exists, git, only, outcomes, write } = require('./cleanupTestRepos');
const { listPrograms, readPsLines, mentionsFolder } = require('./cleanupUsage');

// ---------- files ----------

test('changed, new, ignored and hidden files', async t => {
  const { world, copy } = createFinishedTask(t);
  write(`${copy}/bin/out.dll`);
  write(`${copy}/node_modules/x/index.js`);
  write(`${copy}/conf/copied.txt`, 'a\n');
  // Git has this file with Windows line endings
  world.pullRequests[0].lastMergeSourceCommit.commitId = commitFile(copy, 'windows.txt', 'one\r\ntwo\r\n');
  write(`${copy}/conf/windows.txt`, 'one\r\ntwo\r\n');
  assert.deepEqual(only(await world.items(), 'copy').findings, [], 'outputs, and copies of files that are in git');

  write(`${copy}/.env.local`, 'PASSWORD=1\n');
  write(`${copy}/NOTES.md`, 'my notes\n');
  write(`${copy}/conf/own.txt`, 'own\n');
  write(`${copy}/notes/1.txt`);
  write(`${copy}/notes/2 é.txt`);
  write(`${copy}/work.txt`, 'changed\n');
  git(copy, 'update-index', '--skip-worktree', 'a.txt');
  write(`${copy}/a.txt`, 'hidden change\n');
  const item = only(await world.items(), 'copy');
  assert.deepEqual([item.isTicked, item.isBlocked, item.findings], [false, false, [
    '1 changed file: work.txt',
    '2 files not in git: notes/1.txt, notes/2 é.txt',
    '3 files that git ignores: .env.local, NOTES.md, conf/own.txt',
    '1 changed file that git was told to skip: a.txt'
  ]]);
  assert.equal((await world.remove([item.id]))[0].result, 'skipped');
  assert.ok(exists(`${copy}/.env.local`));
});

test('links in a copy are removed, and what is behind them stays', async t => {
  const { world, copy } = createFinishedTask(t);
  const shared = `${world.root}/shared`;
  write(`${shared}/library/index.js`, 'shared\n');
  fs.symlinkSync(shared, `${copy}/node_modules`, 'junction');
  fs.mkdirSync(`${copy}/bin/deep`, { recursive: true });
  fs.symlinkSync(shared, `${copy}/bin/deep/link`, 'junction');
  const item = only(await world.items(), 'copy');
  assert.equal(item.isTicked, true);
  assert.deepEqual(outcomes(await world.remove([item.id])), [['copy', 'deleted', '']]);
  assert.equal(exists(copy), false);
  assert.equal(fs.readFileSync(`${shared}/library/index.js`, 'utf8'), 'shared\n');

  // The same with a forced removal, where git itself does not check anything
  const other = world.addCopy('4001-other', 'fix/#4001-other');
  write(`${other}/new.txt`);
  fs.symlinkSync(shared, `${other}/linked`, 'junction');
  const otherItem = only(await world.items(), 'copy');
  assert.deepEqual(outcomes(await world.remove([otherItem.id], [otherItem.id])), [['copy', 'deleted', '']]);
  assert.equal(exists(other), false);
  assert.equal(fs.readFileSync(`${shared}/library/index.js`, 'utf8'), 'shared\n');
});

test('very long paths', async t => {
  const { world, copy } = createFinishedTask(t);
  write(`${copy}/node_modules/${Array(12).fill('a-long-folder-name-in-a-package').join('/')}/index.js`);
  const tracked = `${Array(9).fill('another-long-folder-name-in-git').join('/')}/file.txt`;
  const commit = commitFile(copy, tracked);
  world.pullRequests[0].lastMergeSourceCommit.commitId = commit;
  assert.ok(`${copy}/${tracked}`.length > 300);
  const item = only(await world.items(), 'copy');
  assert.deepEqual(item.findings, []);
  assert.deepEqual(outcomes(await world.remove([item.id])), [['copy', 'deleted', '']]);
  assert.equal(exists(copy), false);
});

test('a copy that changes between the list and the deletion', async t => {
  const { world, copy } = createFinishedTask(t);
  const clean = only(await world.items(), 'copy');
  write(`${copy}/new.txt`, 'one\n');
  const [result] = await world.remove([clean.id], [clean.id]);
  assert.deepEqual([result.result, result.reason], ['skipped', 'It changed after you opened the list, so look at it again: 1 file not in git: new.txt']);

  // The loss of this file was confirmed, but not the loss of what was written into it later
  const confirmed = only(await world.items(), 'copy');
  write(`${copy}/new.txt`, 'one and two\n');
  assert.equal((await world.remove([confirmed.id], [confirmed.id]))[0].result, 'skipped');
  assert.equal(fs.readFileSync(`${copy}/new.txt`, 'utf8'), 'one and two\n');

  const again = only(await world.items(), 'copy');
  assert.equal((await world.remove([again.id], [again.id]))[0].result, 'deleted');
});

// ---------- who uses the folder ----------

test('a folder that a running program uses is left as it is', async t => {
  const { world, copy } = createFinishedTask(t);
  write(`${world.root}/shared/index.js`);
  fs.symlinkSync(`${world.root}/shared`, `${copy}/node_modules`, 'junction');
  write(`${copy}/bin/deep/out.txt`);
  const item = only(await world.items(), 'copy');

  // Its command line does not contain the folder, so only Windows knows that it is there
  const code = 'require("fs").openSync("out.txt"); console.log("ready"); setInterval(() => {}, 1000)';
  const program = spawn(process.execPath, ['-e', code], { cwd: `${copy}/bin/deep` });
  const isEnded = new Promise(resolve => program.on('exit', resolve));
  t.after(() => program.kill());
  await new Promise(resolve => program.stdout.once('data', resolve));
  assert.deepEqual(outcomes(await world.remove([item.id])), [['copy', 'skipped', 'A program still works in this folder or has a file of it open']]);
  assert.equal(git(copy, 'status', '--porcelain'), '');
  assert.ok(exists(`${copy}/node_modules/index.js`));

  program.kill();
  await isEnded;
  assert.equal((await world.remove([item.id]))[0].result, 'deleted');
});

test('sessions and programs in the folder block it, and so does a missing answer', async t => {
  const { world, copy } = createFinishedTask(t);
  const windowsPath = copy.replace(/\//g, '\\');
  world.sessions = [{ id: 's1', folder: `${windowsPath}\\src`, name: 'Fix it', isOpen: true }];
  world.programs = [{ id: 1, name: 'node.exe', text: `node "${windowsPath}\\server.js"` }, { id: 2, name: 'other.exe', text: `${copy}-run/x` }];
  const item = only(await world.items(), 'copy');
  assert.deepEqual([item.isBlocked, item.isTicked, item.findings],
    [true, false, ['An open Claude session has its folder here: Fix it', 'A running program uses it: node.exe']]);
  assert.equal((await world.remove([item.id], [item.id]))[0].result, 'skipped');

  world.programs = [];
  world.sessions = [{ id: 's2', folder: world.main, name: '', isOpen: true }];
  world.openSessions = [{ id: 's2', title: 'Elsewhere', workFolders: [`${copy}/src`] }];
  assert.deepEqual(only(await world.items(), 'copy').findings, ['An open Claude session worked here: Elsewhere']);

  const fail = async () => { throw new Error('no answer'); };
  for (const missing of ['findSessions', 'findPrograms']) {
    const { items } = await world.createCleanup({ [missing]: fail }).list('project', '4001');
    assert.equal(only(items, 'copy').isBlocked, true);
  }
  assert.ok(exists(copy));
});

test('the list of programs finds a real one by its command line', async t => {
  const world = createWorld(t);
  const copy = `${world.wt}/4001-api`;
  const program = spawn(process.execPath, ['-e', 'console.log("ready"); setInterval(() => {}, 1000)', `${copy}/server.js`]);
  t.after(() => program.kill());
  await new Promise(resolve => program.stdout.once('data', resolve));
  const found = (await listPrograms()).filter(({ text }) => mentionsFolder(text, copy));
  assert.deepEqual(found.map(({ id }) => id), [program.pid]);
  assert.equal(mentionsFolder('bash -c "cd /h/wt/4001-api && npm start"', 'H:/wt/4001-api'), true);
  assert.equal(mentionsFolder('H:\\\\wt\\\\4001-api\\\\x', 'H:/wt/4001-api'), true);
  assert.equal(mentionsFolder('H:\\wt\\4001-api.log H:/wt/4001-api-run', 'H:/wt/4001-api'), false);
});

test('on Linux and macOS the list of programs comes from ps', () => {
  const output = '    1     0 /sbin/init splash\n 4711  4700 /usr/bin/git -C /home/me/wt/4001-api status\n\n';
  assert.deepEqual(readPsLines(output), [
    { id: 1, parentId: 0, name: 'init', text: '/sbin/init splash' },
    { id: 4711, parentId: 4700, name: 'git', text: '/usr/bin/git -C /home/me/wt/4001-api status' }
  ]);
  assert.equal(mentionsFolder(readPsLines(output)[1].text, '/home/me/wt/4001-api'), true);
});
