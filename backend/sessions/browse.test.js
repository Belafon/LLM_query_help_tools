// Run: node --test backend/sessions/browse.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { listRoots, listFolder, listKnownFolders, openInFileManager, fileManagerCommand } = require('./browse');
const { createTempDir, fakeSession } = require('./testSessions');

test('the roots are the drives on Windows and / with the home folder elsewhere', async () => {
  assert.deepEqual(await listRoots('linux'), [{ name: '/', path: '/' }, { name: 'Home', path: os.homedir() }]);
  if (process.platform === 'win32') {
    const roots = await listRoots('win32');
    assert.ok(roots.every(root => /^[A-Z]:$/.test(root.name) && root.path === `${root.name}\\`));
    assert.ok(roots.some(root => path.resolve(os.homedir()).startsWith(root.name)));
  }
});

test('the drives are checked at the same time, and one that does not answer in time is left out', async () => {
  const asked = [];
  // The first drive exists, the second never answers (a disconnected network drive), all others do not exist
  const stat = root => {
    asked.push(root);
    if (asked.length === 1) return Promise.resolve({ isDirectory: () => true });
    if (asked.length === 2) return new Promise(() => {});
    return Promise.reject(Object.assign(new Error('not there'), { code: 'ENOENT' }));
  };
  const startedAt = Date.now();
  const roots = await listRoots('win32', { stat, timeoutMs: 50 });
  assert.ok(Date.now() - startedAt < 1000, 'the drives were not checked at the same time');
  assert.equal(asked.length, 26);
  assert.deepEqual(roots, [{ name: asked[0].slice(0, 2), path: asked[0] }]);
  // The next dialog waits for the check that still runs instead of starting one more
  await listRoots('win32', { stat, timeoutMs: 50 });
  assert.equal(asked.filter(root => root === asked[1]).length, 1);
  assert.equal(asked.length, 26 + 25);
});

test('a folder lists folders first, node_modules and .git last, and files only when asked', async t => {
  const root = createTempDir(t, 'browse-');
  ['b', 'A10', 'A9', 'node_modules', '.git'].forEach(name => fs.mkdirSync(path.join(root, name)));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'x');
  const listed = await listFolder(root, false);
  assert.deepEqual([listed.path, listed.parent], [root, path.dirname(root)]);
  assert.deepEqual(listed.entries.map(entry => entry.name), ['A9', 'A10', 'b', '.git', 'node_modules']);
  assert.deepEqual((await listFolder(root, true)).entries.map(({ name, isFolder }) => [name, isFolder]).slice(3, 4), [['notes.txt', false]]);
  assert.equal((await listFolder(path.parse(root).root, false)).parent, null);
  await assert.rejects(listFolder(path.join(root, 'missing'), false), /does not exist on this PC/);
  await assert.rejects(listFolder(path.join(root, 'notes.txt'), false), /is a file, not a folder/);
  await assert.rejects(listFolder('relative', false), /must be a full path/);
});

test('known folders are the desktops and the folders of sessions, once each, only when they exist', t => {
  const root = createTempDir(t, 'browse-known-');
  const desktop = path.join(root, 'App');
  const api = path.join(root, 'Api');
  [desktop, api].forEach(folder => fs.mkdirSync(folder));
  const sessions = [fakeSession('a', { cwd: api, day: 1 }), fakeSession('b', { cwd: path.join(root, 'gone'), day: 3 }), fakeSession('c', { cwd: desktop, day: 2 })];
  assert.deepEqual(listKnownFolders(sessions, [desktop]), [{ name: 'App', path: desktop }, { name: 'Api', path: api }]);
});

test('Open starts Explorer, open or xdg-open with the path as its only argument', async t => {
  assert.deepEqual(fileManagerCommand('C:\\work', true, 'win32'), ['explorer.exe', ['C:\\work']]);
  assert.deepEqual(fileManagerCommand('C:\\work\\a.txt', false, 'win32'), ['explorer.exe', ['/select,', 'C:\\work\\a.txt']]);
  assert.deepEqual(fileManagerCommand('/home/me/work', true, 'linux'), ['xdg-open', ['/home/me/work']]);
  assert.deepEqual(fileManagerCommand('/Users/me/a.txt', false, 'darwin'), ['open', ['-R', '/Users/me/a.txt']]);

  const root = createTempDir(t, 'browse-open-');
  const file = path.join(root, 'a.txt');
  fs.writeFileSync(file, 'x');
  const started = [];
  const start = async (command, args) => started.push([command, args]);
  await openInFileManager(file, { platform: 'linux', start });
  await openInFileManager(root, { platform: 'win32', start });
  assert.deepEqual(started, [['xdg-open', [root]], ['explorer.exe', [root]]]);
  await assert.rejects(openInFileManager(path.join(root, 'missing'), { start }), /does not exist on this PC/);
});
