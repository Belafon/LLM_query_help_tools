// Undo for every change of the library. A change remembers, for each folder and session entry it touched, how it
// looked before and after. Undo puts back the "before", but only when nothing has changed them since.
// Kept in memory only: after a restart of the backend an undo answers that it is no longer possible.
const { randomBytes } = require('crypto');
const { ConflictError } = require('../work/taskSettings');
const { MAX_DEPTH, changeLibrary, findFolder, findSibling, depthOf, heightOf } = require('./library');

const KEPT_CHANGES = 50;
const GONE = 'This change can no longer be undone.';
const CHANGED_SINCE = 'This was changed again in the meantime, so it cannot be undone.';
const FOLDERS_CHANGED = 'This can no longer be undone, because the folders changed since.';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = value => (value === undefined ? undefined : structuredClone(value));

// The folders and session entries that differ, each with its state before and after (undefined = did not exist)
function diffLibraries(before, after) {
  const items = [];
  const foldersBefore = new Map(before.folders.map(folder => [folder.id, folder]));
  const foldersAfter = new Map(after.folders.map(folder => [folder.id, folder]));
  for (const id of new Set([...foldersBefore.keys(), ...foldersAfter.keys()])) {
    if (!same(foldersBefore.get(id), foldersAfter.get(id))) items.push({ kind: 'folder', id, before: clone(foldersBefore.get(id)), after: clone(foldersAfter.get(id)) });
  }
  for (const id of new Set([...Object.keys(before.sessions), ...Object.keys(after.sessions)])) {
    if (!same(before.sessions[id], after.sessions[id])) items.push({ kind: 'session', id, before: clone(before.sessions[id]), after: clone(after.sessions[id]) });
  }
  return items;
}

const currentOf = (library, { kind, id }) => (kind === 'folder' ? library.folders.find(folder => folder.id === id) : library.sessions[id]);

function putBack(library, { kind, id, before }) {
  if (kind === 'session') {
    if (before === undefined) delete library.sessions[id];
    else library.sessions[id] = clone(before);
    return;
  }
  const index = library.folders.findIndex(folder => folder.id === id);
  if (index !== -1) library.folders.splice(index, 1);
  if (before !== undefined) library.folders.push(clone(before));
}

// A folder that the undo would remove must not have got sessions or subfolders since
function leavesOrphans(library, items) {
  const removed = new Set(items.filter(({ kind, before }) => kind === 'folder' && before === undefined).map(({ id }) => id));
  if (!removed.size) return false;
  return library.folders.some(folder => removed.has(folder.parentId))
    || Object.values(library.sessions).some(entry => removed.has(entry.folderId));
}

// True when the parents above the folder run in a circle
function isInLoop(library, folder) {
  const seen = new Set([folder.id]);
  for (let parent = findFolder(library, folder.parentId); parent; parent = findFolder(library, parent.parentId)) {
    if (seen.has(parent.id)) return true;
    seen.add(parent.id);
  }
  return false;
}

// The folders that an undo puts back are checked against the tree as it is now: other changes since may have moved
// their parent into them, deleted their parent, taken their name or added levels below them.
function breaksTree(library, folderIds) {
  return folderIds.map(id => findFolder(library, id)).filter(Boolean).some(folder =>
    (folder.parentId !== null && !findFolder(library, folder.parentId))
    || isInLoop(library, folder)
    || findSibling(library, folder.parentId, folder.name, folder.id) !== null
    || depthOf(library, folder) + heightOf(library, folder.id) - 1 > MAX_DEPTH);
}

// The inverse of a change, applied as a whole or not at all. It is tried on a copy first.
function applyUndo(library, items) {
  if (items.some(item => !same(currentOf(library, item), item.after))) throw new ConflictError(CHANGED_SINCE);
  const result = structuredClone(library);
  items.forEach(item => putBack(result, item));
  if (leavesOrphans(result, items)) throw new ConflictError(CHANGED_SINCE);
  const putBackFolders = items.filter(({ kind, before }) => kind === 'folder' && before !== undefined).map(({ id }) => id);
  if (breaksTree(result, putBackFolders)) throw new ConflictError(FOLDERS_CHANGED);
  items.forEach(item => putBack(library, item));
}

function createUndoStore({ cockpitDir }) {
  const changes = new Map();

  function remember(items) {
    if (!items.length) return null;
    const token = `u_${randomBytes(9).toString('hex')}`;
    changes.set(token, items);
    while (changes.size > KEPT_CHANGES) changes.delete(changes.keys().next().value);
    return token;
  }

  // Runs `change(library)` like changeLibrary and returns { result, undo }. `undo` is null when nothing changed.
  function change(action) {
    let items = [];
    const result = changeLibrary(cockpitDir, library => {
      const before = structuredClone(library);
      const answer = action(library);
      items = diffLibraries(before, library);
      return answer;
    });
    return { result, undo: remember(items) };
  }

  function undo(token) {
    const items = typeof token === 'string' && changes.get(token);
    if (!items) throw new ConflictError(GONE);
    changeLibrary(cockpitDir, library => applyUndo(library, items));
    changes.delete(token);
  }

  return { change, undo };
}

module.exports = { createUndoStore, diffLibraries, applyUndo };
