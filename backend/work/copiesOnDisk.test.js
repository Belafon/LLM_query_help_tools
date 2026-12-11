// Run: node --test backend/work/copiesOnDisk.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listEntries } = require('./copiesOnDisk');

const REMOTE = 'https://devops.example/Org/P/_git/api-repo';

function write(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

test('worktrees are copies with their branch, main clones are skipped, the rest is other files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copies-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'wt');
  const clone = path.join(folder, '3001-main-clone');
  const gitFolder = path.join(clone, '.git', 'worktrees', 'streams');

  write(path.join(clone, '.git', 'HEAD'), 'ref: refs/heads/fix/#3001-x\n');
  write(path.join(clone, '.git', 'config'), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${REMOTE}\n`);
  write(path.join(gitFolder, 'HEAD'), 'ref: refs/heads/feature/#3001-streams\n');
  write(path.join(gitFolder, 'commondir'), '../..\n');
  write(path.join(folder, 'streams-api', '.git'), `gitdir: ${gitFolder}\n`);
  write(path.join(folder, '3001-broken', '.git'), 'gitdir: Q:/gone\n');
  write(path.join(folder, '3001-results', 'a.trx'), '');
  write(path.join(folder, '3001.log'), '');

  const desktopFolder = path.join(root, 'desktop');
  write(path.join(clone, '.gitmodules'), '[submodule "lib"]\n\tpath = src/Lib\n\turl = ../lib-repo/\n');
  write(path.join(desktopFolder, 'copy', '.git'), `gitdir: ${gitFolder}\n`);
  const missingDrive = path.join(root, 'missing-drive');
  const { entries, copies, unreadableFolders } = await listEntries([missingDrive, folder], [desktopFolder, folder, missingDrive]);
  assert.deepEqual(unreadableFolders, [missingDrive]);

  const slashes = value => value.replace(/\\/g, '/');
  const byName = (x, y) => x.name.localeCompare(y.name);
  const other = name => ({ name, isRepoCopy: false, branch: null, remoteUrl: null });
  const streams = { isRepoCopy: true, branch: 'feature/#3001-streams', remoteUrl: REMOTE, isMainClone: false, mainClonePath: slashes(clone), submodules: [] };
  const streamsApi = { ...streams, name: 'streams-api', path: slashes(path.join(folder, 'streams-api')) };
  const sorted = entries.sort(byName);
  assert.deepEqual(sorted.map(entry => entry.name), ['3001-broken', '3001-results', '3001.log', 'streams-api']);
  assert.deepEqual([sorted[0].isRepoCopy, sorted[0].branch, sorted[0].remoteUrl], [true, null, null]);
  assert.deepEqual(sorted.slice(1), [other('3001-results'), other('3001.log'), streamsApi]);

  // Copies also include main clones and the desktop folders, and each one only once
  assert.deepEqual(copies.sort(byName).map(copy => copy.name), ['3001-broken', '3001-main-clone', 'copy', 'streams-api']);
  assert.deepEqual(copies[1], {
    name: '3001-main-clone', isRepoCopy: true, branch: 'fix/#3001-x', remoteUrl: REMOTE, path: slashes(clone), isMainClone: true,
    mainClonePath: slashes(clone), submodules: [{ path: 'src/Lib', remoteUrl: '../lib-repo' }]
  });
  assert.deepEqual(copies[2], { ...streams, name: 'copy', path: slashes(path.join(desktopFolder, 'copy')) });
});
