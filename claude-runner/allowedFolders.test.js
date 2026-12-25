// Run: node --test "claude-runner/*.test.js"
// The folders that the library of sessions adds to the folders of the workspaces.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createFolderCheck } = require('./allowedFolders');
const { startRunner, createFolders, writeTranscript } = require('./testRunner');

const folderReference = (value, extra) => ({ id: randomUUID(), kind: 'folder', value, label: null, repo: null, isWorkFolder: false, addedBy: 'user', ...extra });

function writeLibrary(cockpitDir, references) {
  const file = path.join(cockpitDir, 'sessions', 'library.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, folders: [{ id: 'f1', parentId: null, name: 'Tools', references }], sessions: {}, runs: [] }));
}

// Folders outside the workspaces: one the user made a work folder, one the user added, one only Claude proposed
function createLibraryFolders(t) {
  const folders = createFolders(t);
  const make = name => {
    const folder = path.join(folders.root, name);
    fs.mkdirSync(folder);
    return folder;
  };
  const named = { work: make('Tools'), added: make('Notes'), proposed: make('Proposed'), proposedWork: make('ProposedWork') };
  writeLibrary(folders.cockpitDir, [
    folderReference(named.work, { isWorkFolder: true }),
    folderReference(named.added),
    folderReference(named.proposed, { addedBy: 'claude' }),
    folderReference(named.proposedWork, { addedBy: 'claude', isWorkFolder: true }),
    folderReference('relative/path', { isWorkFolder: true })
  ]);
  return { ...folders, ...named };
}

test('a work folder that the user set may hold new sessions, other user folders only in addition', async t => {
  const folders = createLibraryFolders(t);
  const isAllowed = createFolderCheck(folders.cockpitDir);
  assert.equal(await isAllowed(folders.work), true);
  assert.equal(await isAllowed(path.join(folders.work, '.')), true);
  assert.equal(await isAllowed(folders.work, { isAdditional: true }), true);
  assert.equal(await isAllowed(folders.added), false);
  assert.equal(await isAllowed(folders.added, { isAdditional: true }), true);
  // The desktops of the workspaces still count
  assert.equal(await isAllowed(folders.desktop), true);
});

test('folders that only Claude added grant nothing, and neither does a damaged library', async t => {
  const folders = createLibraryFolders(t);
  const isAllowed = createFolderCheck(folders.cockpitDir);
  for (const folder of [folders.proposed, folders.proposedWork, folders.root, `${folders.work}${path.sep}..`]) {
    assert.equal(await isAllowed(folder), false, folder);
    assert.equal(await isAllowed(folder, { isAdditional: true }), false, folder);
  }
  fs.writeFileSync(path.join(folders.cockpitDir, 'sessions', 'library.json'), '{ not json');
  assert.equal(await isAllowed(folders.work), false);
  assert.equal(await isAllowed(folders.desktop), true);
});

test('the library cannot open a whole drive, the home folder, Claude\'s folder or the app\'s data', async t => {
  const folders = createFolders(t);
  const configDir = path.join(folders.root, 'claude');
  fs.mkdirSync(path.join(configDir, 'projects'), { recursive: true });
  const never = [os.homedir(), path.parse(folders.root).root, configDir, folders.cockpitDir];
  // As a damaged or hand-edited library.json could name them
  writeLibrary(folders.cockpitDir, never.map(value => folderReference(value, { isWorkFolder: true })));
  const isAllowed = createFolderCheck(folders.cockpitDir, { configDir });
  for (const folder of [...never, path.join(configDir, 'projects'), path.join(folders.cockpitDir, 'demo')]) {
    assert.equal(await isAllowed(folder), false, folder);
    assert.equal(await isAllowed(folder, { isAdditional: true }), false, folder);
  }
  // A folder of the user that contains them still does not open them
  writeLibrary(folders.cockpitDir, [folderReference(folders.root, { isWorkFolder: true })]);
  assert.equal(await isAllowed(folders.root), true);
  assert.equal(await isAllowed(path.join(folders.cockpitDir, 'demo')), false);
  assert.equal(await isAllowed(path.join(configDir, 'projects'), { isAdditional: true }), false);
});

test('folders of the library are compared without regard to case on Windows only', async t => {
  const folders = createFolders(t);
  const [named, otherCase] = [path.join(folders.root, 'Tools'), path.join(folders.root, 'tools')];
  fs.mkdirSync(named);
  // On Linux these are two folders
  if (!fs.existsSync(otherCase)) fs.mkdirSync(otherCase);
  writeLibrary(folders.cockpitDir, [folderReference(named, { isWorkFolder: true })]);
  const isAllowed = createFolderCheck(folders.cockpitDir);
  assert.equal(await isAllowed(named), true);
  assert.equal(await isAllowed(otherCase), process.platform === 'win32');
  assert.equal(await isAllowed(path.join(otherCase, '.'), { isAdditional: true }), process.platform === 'win32');
});

test('an existing session may be opened in the folder that its own transcript names', async t => {
  const folders = createLibraryFolders(t);
  const isAllowed = createFolderCheck(folders.cockpitDir, { projectsDir: folders.projectsDir });
  const elsewhere = path.join(folders.root, 'Elsewhere');
  fs.mkdirSync(elsewhere);
  const entry = { type: 'user', cwd: elsewhere, message: { role: 'user', content: 'Hello' } };
  const sessionId = writeTranscript(folders, [{ type: 'file-history-snapshot' }, entry], { cwd: elsewhere });
  assert.equal(await isAllowed(elsewhere, { sessionId }), true);
  // Not for a new session, not as an additional folder, and not for another session
  assert.equal(await isAllowed(elsewhere), false);
  assert.equal(await isAllowed(elsewhere, { sessionId, isAdditional: true }), false);
  assert.equal(await isAllowed(elsewhere, { sessionId: randomUUID() }), false);
  assert.equal(await isAllowed(elsewhere, { sessionId: '../x' }), false);
  // Without the folder of transcripts the rule is off
  assert.equal(await createFolderCheck(folders.cockpitDir)(elsewhere, { sessionId }), false);

  // A transcript in the project folder of this path that names another folder does not count
  const other = path.join(folders.root, 'Other');
  fs.mkdirSync(other);
  const misplaced = writeTranscript(folders, [{ ...entry, cwd: other }], { cwd: elsewhere });
  assert.equal(await isAllowed(elsewhere, { sessionId: misplaced }), false);
});

test('the runner starts and opens sessions in these folders', async t => {
  const folders = createLibraryFolders(t);
  const runner = await startRunner(t, { folders });
  assert.equal((await runner.startSession({ cwd: folders.work, additionalDirectories: [folders.added] })).status, 201);
  assert.equal((await runner.startSession({ cwd: folders.added })).status, 403);
  assert.equal((await runner.startSession({ cwd: folders.proposedWork })).status, 403);
  assert.deepEqual(runner.claude.processes.map(({ options }) => [options.cwd, options.additionalDirectories]), [[folders.work, [folders.added]]]);

  const elsewhere = path.join(folders.root, 'Elsewhere');
  fs.mkdirSync(elsewhere);
  const sessionId = writeTranscript(folders, [{ type: 'user', cwd: elsewhere, timestamp: '2026-01-01T10:00:00.000Z', message: { role: 'user', content: 'Hello' } }], { cwd: elsewhere });
  const messages = cwd => fetch(`${runner.url}/sessions/${sessionId}/messages?cwd=${encodeURIComponent(cwd)}`);
  assert.equal((await messages(elsewhere)).status, 200);
  assert.equal((await fetch(`${runner.url}/sessions/${randomUUID()}/messages?cwd=${encodeURIComponent(elsewhere)}`)).status, 403);
});
