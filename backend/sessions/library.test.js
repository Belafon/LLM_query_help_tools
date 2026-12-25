// Run: node --test backend/sessions/library.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readLibrary, changeLibrary, pathOf, findFolder } = require('./library');
const {
  createFolder, changeFolder, deleteFolder, addReference, changeReference, removeReference, moveSessions, describeSessionByUser
} = require('./libraryChanges');
const { recognizeReference } = require('./references');
const { createUndoStore } = require('./undo');
const { whyNeverAllowed } = require('./folderGuard');
const { createTempDir } = require('./testSessions');

function setUp(t) {
  const cockpitDir = createTempDir(t, 'library-');
  const undoStore = createUndoStore({ cockpitDir });
  const run = action => undoStore.change(action);
  return { cockpitDir, undoStore, run, read: () => readLibrary(cockpitDir) };
}

const nameOf = (library, id) => findFolder(library, id).name;

// ---------- folders ----------

test('a missing library is empty, and a damaged one is an error that names the file', t => {
  const { cockpitDir, read } = setUp(t);
  assert.deepEqual(read(), { version: 1, folders: [], sessions: {}, runs: [] });
  fs.mkdirSync(path.join(cockpitDir, 'sessions'));
  fs.writeFileSync(path.join(cockpitDir, 'sessions', 'library.json'), '{ broken');
  assert.throws(read, /library\.json cannot be read/);
  assert.throws(() => changeLibrary(cockpitDir, () => {}), /damaged/);
});

test('folders are created by the user, with names that are unique next to each other', t => {
  const { run, read } = setUp(t);
  const { result: project } = run(library => createFolder(library, { name: '  IdentLock  ', description: 'The product' }));
  const { result: area } = run(library => createFolder(library, { parentId: project.id, name: 'RestApi' }));
  assert.deepEqual([project.name, project.createdBy, project.descriptionBy, project.parentId], ['IdentLock', 'user', 'user', null]);
  assert.equal(pathOf(read(), area), 'IdentLock › RestApi');
  assert.throws(() => run(library => createFolder(library, { parentId: project.id, name: 'restapi' })), /already there/);
  assert.throws(() => run(library => createFolder(library, { name: '' })), /1 to 80 characters/);
  assert.throws(() => run(library => createFolder(library, { name: 'x'.repeat(81) })), /1 to 80 characters/);
  assert.throws(() => run(library => createFolder(library, { parentId: 'f_missing', name: 'A' })), /does not exist/);
  // The same name is fine in another place
  assert.doesNotThrow(() => run(library => createFolder(library, { name: 'RestApi' })));
});

test('the library has at most 6 levels, also when a folder with subfolders is moved', t => {
  const { run } = setUp(t);
  let parentId = null;
  const ids = [];
  for (let level = 1; level <= 6; level += 1) {
    ({ id: parentId } = run(library => createFolder(library, { parentId, name: `Level ${level}` })).result);
    ids.push(parentId);
  }
  assert.throws(() => run(library => createFolder(library, { parentId, name: 'Level 7' })), /at most 6 levels/);
  const { result: other } = run(library => createFolder(library, { name: 'Other' }));
  run(library => createFolder(library, { parentId: other.id, name: 'Child' }));
  assert.throws(() => run(library => changeFolder(library, other.id, { parentId: ids[4] })), /at most 6 levels/);
  assert.doesNotThrow(() => run(library => changeFolder(library, other.id, { parentId: ids[3] })));
});

test('a rename by the user makes the folder the user\'s, and a folder cannot go into itself', t => {
  const { run, read } = setUp(t);
  const { result: top } = run(library => {
    const folder = createFolder(library, { name: 'Claude made this' });
    Object.assign(folder, { createdBy: 'claude', descriptionBy: 'claude' });
    return folder;
  });
  const { result: child } = run(library => createFolder(library, { parentId: top.id, name: 'Child' }));
  run(library => changeFolder(library, top.id, { name: 'Mine now', description: 'Why it exists' }));
  const saved = findFolder(read(), top.id);
  assert.deepEqual([saved.name, saved.createdBy, saved.description, saved.descriptionBy], ['Mine now', 'user', 'Why it exists', 'user']);
  assert.throws(() => run(library => changeFolder(library, top.id, { parentId: child.id })), /into itself/);
  assert.throws(() => run(library => changeFolder(library, top.id, { parentId: top.id })), /into itself/);
});

test('a folder marked as done keeps its place and first date, and reopening and undo give it back', t => {
  const { run, read, undoStore } = setUp(t);
  const { result: area } = run(library => createFolder(library, { name: 'RestApi' }));
  const { result: task } = run(library => createFolder(library, { parentId: area.id, name: '4351' }));
  assert.equal(findFolder(read(), task.id).doneAt, null);
  const { undo: doneUndo } = run(library => changeFolder(library, task.id, { done: true }));
  const { doneAt, parentId } = findFolder(read(), task.id);
  assert.match(doneAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(parentId, area.id);
  // Marking it again changes nothing, so there is nothing to undo
  assert.equal(run(library => changeFolder(library, task.id, { done: true })).undo, null);
  undoStore.undo(doneUndo);
  assert.equal(findFolder(read(), task.id).doneAt, null);
  run(library => changeFolder(library, task.id, { done: true }));
  run(library => changeFolder(library, task.id, { done: false }));
  assert.equal(findFolder(read(), task.id).doneAt, null);
  assert.throws(() => run(library => changeFolder(library, task.id, { done: 'yes' })), /"done" must be true or false/);
});

test('deleting a folder moves its sessions and subfolders to the parent', t => {
  const { run, read } = setUp(t);
  const { result: top } = run(library => createFolder(library, { name: 'Top' }));
  const { result: middle } = run(library => createFolder(library, { parentId: top.id, name: 'Middle' }));
  const { result: bottom } = run(library => createFolder(library, { parentId: middle.id, name: 'Bottom' }));
  run(library => moveSessions(library, ['s1'], middle.id));
  run(library => deleteFolder(library, middle.id));
  const library = read();
  assert.deepEqual([findFolder(library, bottom.id).parentId, library.sessions.s1.folderId, findFolder(library, middle.id)], [top.id, top.id, null]);
  run(library => deleteFolder(library, top.id));
  assert.equal(read().sessions.s1.folderId, null);

  const { result: a } = run(current => createFolder(current, { name: 'A' }));
  run(current => createFolder(current, { name: 'Same' }));
  run(current => createFolder(current, { parentId: a.id, name: 'same' }));
  assert.throws(() => run(current => deleteFolder(current, a.id)), /cannot move up/);
});

// ---------- references ----------

test('the kind of a reference is recognised from the text', async t => {
  const folder = createTempDir(t, 'reference-');
  const file = path.join(folder, 'notes.txt');
  fs.writeFileSync(file, 'x');
  const repos = [{ name: 'RestApi', repository: 'RD_IDENTLOCK2_RESTAPI' }];
  const kinds = async value => {
    const { kind, value: saved, repo } = await recognizeReference(value, undefined, repos);
    return [kind, saved, repo];
  };
  assert.deepEqual(await kinds('4351'), ['task', '4351', null]);
  assert.deepEqual(await kinds(' #4351 '), ['task', '4351', null]);
  assert.deepEqual(await kinds('!2960'), ['pullRequest', '2960', null]);
  assert.deepEqual(await kinds('PR 2960'), ['pullRequest', '2960', null]);
  assert.deepEqual(await kinds('https://devops.example/Org/P/_git/RD_IDENTLOCK2_RESTAPI/pullrequest/2960?_a=files'), ['pullRequest', '2960', 'RestApi']);
  assert.deepEqual(await kinds('https://devops.example/Org/P/_git/Other/pullrequest/12'), ['pullRequest', '12', 'Other']);
  assert.deepEqual(await kinds('https://example.com/a b'), ['url', 'https://example.com/a%20b', null]);
  assert.deepEqual(await kinds(folder), ['folder', folder, null]);
  assert.deepEqual(await kinds(`"${file}"`), ['file', file, null]);
  assert.deepEqual(await kinds('refs/heads/fix/job-permissions'), ['branch', 'fix/job-permissions', null]);
  await assert.rejects(recognizeReference(path.join(folder, 'missing')), /does not exist/);
  await assert.rejects(recognizeReference('two words'), /not a task number/);
  await assert.rejects(recognizeReference(''), /Type a task number/);
  await assert.rejects(recognizeReference('abc', 'task'), /A task is a number/);
  await assert.rejects(recognizeReference(file, 'folder'), /is a file, not a folder/);
  await assert.rejects(recognizeReference('x', 'person'), /kind must be one of/);
});

test('a folder has one work folder, and making a reference the work folder confirms it', async t => {
  const { run, read } = setUp(t);
  const disk = createTempDir(t, 'work-folder-');
  fs.mkdirSync(path.join(disk, 'two'));
  const { result: folder } = run(library => createFolder(library, { name: 'Project' }));
  const first = await recognizeReference(disk);
  const { result: own } = run(library => addReference(library, folder.id, first, { isWorkFolder: true }));
  const { result: claudes } = run(library => addReference(library, folder.id, { kind: 'folder', value: path.join(disk, 'two'), repo: null }, { addedBy: 'claude' }));
  assert.throws(() => run(library => addReference(library, folder.id, first)), /already has this reference/);
  const { result: task } = run(library => addReference(library, folder.id, { kind: 'task', value: '4351', repo: null }, { label: 'Main task' }));
  assert.throws(() => run(library => changeReference(library, folder.id, task.id, { isWorkFolder: true })), /Only a folder/);

  run(library => changeReference(library, folder.id, claudes.id, { isWorkFolder: true }));
  const references = findFolder(read(), folder.id).references;
  assert.deepEqual(references.map(({ id, isWorkFolder, addedBy }) => [id, isWorkFolder, addedBy]), [
    [own.id, false, 'user'], [claudes.id, true, 'user'], [task.id, false, 'user']
  ]);
  run(library => changeReference(library, folder.id, task.id, { label: '  New   label ' }));
  assert.equal(findFolder(read(), folder.id).references[2].label, 'New label');
  run(library => removeReference(library, folder.id, task.id));
  assert.equal(findFolder(read(), folder.id).references.length, 2);
  assert.throws(() => run(library => removeReference(library, folder.id, task.id)), /does not exist any more/);
});

test('adding again a reference that Claude added confirms it, and a folder where Claude may never work is refused', async t => {
  const { cockpitDir, run, read, undoStore } = setUp(t);
  const disk = createTempDir(t, 'confirm-');
  const guard = folder => whyNeverAllowed(folder, { cockpitDir });
  const { result: folder } = run(library => createFolder(library, { name: 'Project' }));
  const { result: claudes } = run(library => addReference(library, folder.id, { kind: 'folder', value: disk, repo: null }, { addedBy: 'claude' }));
  const { result: confirmed, undo } = run(library => addReference(library, folder.id, { kind: 'folder', value: disk, repo: null }, { isWorkFolder: true, whyNeverAllowed: guard }));
  assert.deepEqual([confirmed.id, confirmed.addedBy, confirmed.isWorkFolder], [claudes.id, 'user', true]);
  assert.match(undo, /^u_/);
  undoStore.undo(undo);
  assert.deepEqual(findFolder(read(), folder.id).references.map(({ addedBy, isWorkFolder }) => [addedBy, isWorkFolder]), [['claude', false]]);

  const { undo: confirmUndo } = run(library => changeReference(library, folder.id, claudes.id, { confirm: true }, { whyNeverAllowed: guard }));
  assert.equal(findFolder(read(), folder.id).references[0].addedBy, 'user');
  undoStore.undo(confirmUndo);
  assert.equal(findFolder(read(), folder.id).references[0].addedBy, 'claude');
  assert.throws(() => run(library => changeReference(library, folder.id, claudes.id, { confirm: 'yes' })), /"confirm" must be true or false/);

  // The app's own data: neither added by the user nor confirmed
  const data = path.join(cockpitDir, 'sessions');
  assert.throws(() => run(library => addReference(library, folder.id, { kind: 'folder', value: data, repo: null }, { whyNeverAllowed: guard })), /app's own data/);
  const { result: hidden } = run(library => addReference(library, folder.id, { kind: 'folder', value: data, repo: null }, { addedBy: 'claude', whyNeverAllowed: guard }));
  assert.throws(() => run(library => changeReference(library, folder.id, hidden.id, { confirm: true }, { whyNeverAllowed: guard })), /app's own data/);
  assert.throws(() => run(library => changeReference(library, folder.id, hidden.id, { isWorkFolder: true }, { whyNeverAllowed: guard })), /app's own data/);
  assert.equal(findFolder(read(), folder.id).references.find(({ id }) => id === hidden.id).addedBy, 'claude');
});

// ---------- sessions ----------

test('moved sessions are placed by the user, and an empty about line goes back to Claude', t => {
  const { run, read } = setUp(t);
  const { result: folder } = run(library => createFolder(library, { name: 'Project' }));
  run(library => moveSessions(library, ['s1', 's2'], folder.id));
  assert.deepEqual([read().sessions.s1.folderId, read().sessions.s1.placedBy, read().sessions.s2.placedInRun], [folder.id, 'user', null]);
  run(library => moveSessions(library, ['s1'], null));
  assert.deepEqual([read().sessions.s1.folderId, read().sessions.s1.placedBy], [null, 'user']);
  assert.throws(() => run(library => moveSessions(library, [], folder.id)), /at least one/);
  assert.throws(() => run(library => moveSessions(library, ['../x'], folder.id)), /not the id/);
  assert.throws(() => run(library => moveSessions(library, ['s1'], 'f_gone')), /does not exist/);

  run(library => describeSessionByUser(library, 's2', '  Fixes   the login '));
  assert.deepEqual([read().sessions.s2.about, read().sessions.s2.aboutBy], ['Fixes the login', 'user']);
  run(library => describeSessionByUser(library, 's2', ''));
  assert.deepEqual([read().sessions.s2.about, read().sessions.s2.aboutBy], [null, null]);
});

// ---------- undo ----------

test('every change can be undone once, as long as nothing changed it since', t => {
  const { run, read, undoStore } = setUp(t);
  const { result: folder, undo: createUndo } = run(library => createFolder(library, { name: 'Project' }));
  const { undo: renameUndo } = run(library => changeFolder(library, folder.id, { name: 'Renamed' }));
  undoStore.undo(renameUndo);
  assert.equal(nameOf(read(), folder.id), 'Project');
  assert.throws(() => undoStore.undo(renameUndo), /no longer be undone/);

  const { undo: moveUndo } = run(library => moveSessions(library, ['s1'], folder.id));
  run(library => describeSessionByUser(library, 's1', 'Changed since'));
  assert.throws(() => undoStore.undo(moveUndo), error => error.constructor.name === 'ConflictError' && /changed again/.test(error.message));
  assert.equal(read().sessions.s1.folderId, folder.id);

  const { undo: nothing } = run(library => changeFolder(library, folder.id, { name: 'Project' }));
  assert.equal(nothing, null);
  assert.throws(() => undoStore.undo('u_unknown'), /no longer be undone/);
  assert.throws(() => undoStore.undo(createUndo), /changed again/);
});

test('undoing a deleted folder brings back its place, its subfolders and its sessions', t => {
  const { run, read, undoStore } = setUp(t);
  const { result: top } = run(library => createFolder(library, { name: 'Top' }));
  const { result: middle } = run(library => createFolder(library, { parentId: top.id, name: 'Middle' }));
  const { result: bottom } = run(library => createFolder(library, { parentId: middle.id, name: 'Bottom' }));
  run(library => moveSessions(library, ['s1'], middle.id));
  const before = read();
  const { undo } = run(library => deleteFolder(library, middle.id));
  undoStore.undo(undo);
  const after = read();
  assert.deepEqual(findFolder(after, middle.id), findFolder(before, middle.id));
  assert.deepEqual([findFolder(after, bottom.id).parentId, after.sessions.s1.folderId], [middle.id, middle.id]);
});

// Changes made after the one that is undone may make its old state impossible now
test('an undo that would break the tree of folders changes nothing', t => {
  const { run, read, undoStore } = setUp(t);
  const FOLDERS_CHANGED = { message: 'This can no longer be undone, because the folders changed since.' };
  const create = (name, parentId = null) => run(library => createFolder(library, { parentId, name })).result.id;

  // A folder loop: A was in X, went to the top, then X went into A
  const x = create('X');
  const a = create('A', x);
  const { undo: toTop } = run(library => changeFolder(library, a, { parentId: null }));
  run(library => changeFolder(library, x, { parentId: a }));
  assert.throws(() => undoStore.undo(toTop), FOLDERS_CHANGED);
  assert.deepEqual([findFolder(read(), a).parentId, findFolder(read(), x).parentId], [null, a]);

  // A parent that is gone: C was deleted, then its parent P
  const p = create('P');
  const c = create('C', p);
  const { undo: deleteChild } = run(library => deleteFolder(library, c));
  run(library => deleteFolder(library, p));
  assert.throws(() => undoStore.undo(deleteChild), FOLDERS_CHANGED);
  assert.equal(findFolder(read(), c), null);

  // A name that is taken: "Old" was renamed to "New", then another "Old" was made
  const old = create('Old');
  const { undo: rename } = run(library => changeFolder(library, old, { name: 'New' }));
  create('old');
  assert.throws(() => undoStore.undo(rename), FOLDERS_CHANGED);
  assert.equal(nameOf(read(), old), 'New');

  // Too deep: M went from level 4 to the top, then got more levels below it
  let parentId = null;
  for (const name of ['L1', 'L2', 'L3']) parentId = create(name, parentId);
  const m = create('M', parentId);
  const m1 = create('M1', m);
  const { undo: moveUp } = run(library => changeFolder(library, m, { parentId: null }));
  const m2 = create('M2', m1);
  const m3 = create('M3', m2);
  assert.throws(() => undoStore.undo(moveUp), FOLDERS_CHANGED);
  assert.equal(findFolder(read(), m).parentId, null);
  // Without the extra levels the same undo works
  run(library => deleteFolder(library, m3));
  run(library => deleteFolder(library, m2));
  assert.doesNotThrow(() => undoStore.undo(moveUp));
  assert.equal(findFolder(read(), m).parentId, parentId);
});

test('only the last 50 changes can be undone', t => {
  const { run, undoStore } = setUp(t);
  const tokens = Array.from({ length: 51 }, (value, index) => run(library => createFolder(library, { name: `Folder ${index}` })).undo);
  assert.throws(() => undoStore.undo(tokens[0]), /no longer be undone/);
  assert.doesNotThrow(() => undoStore.undo(tokens[50]));
});
