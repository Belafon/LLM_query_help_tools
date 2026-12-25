// The changes that the user makes on the Sessions page. Pure functions on the library: the router runs them inside
// changeLibrary, so that each one is saved, broadcast and can be undone.
const { InputError } = require('../work/taskSettings');
const {
  newId, requireFolder, childrenOf, checkName, checkDescription, requireFreeName, checkPlace, findSibling, entryOf
} = require('./library');
const { checkLabel, sameReference } = require('./references');
const { whyNeverAllowed: defaultGuard } = require('./folderGuard');

const MAX_USER_ABOUT_LENGTH = 300;
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

const now = () => new Date().toISOString();

function checkSessionId(id) {
  if (typeof id !== 'string' || !SESSION_ID.test(id)) throw new InputError('This is not the id of a session.');
  return id;
}

// ---------- folders ----------

// Made by the user, so Claude never renames, moves or describes it
function createFolder(library, { parentId = null, name, description = '' }) {
  const checkedName = checkName(name);
  checkPlace(library, null, parentId);
  requireFreeName(library, parentId, checkedName);
  const folder = {
    id: newId('f'), parentId, name: checkedName,
    description: checkDescription(description), descriptionBy: 'user',
    createdBy: 'user', createdAt: now(), createdInRun: null, doneAt: null, references: []
  };
  library.folders.push(folder);
  return folder;
}

// A rename by the user makes the folder the user's, so that Claude treats it as such from then on.
// `done` true marks the folder as done (finished work, shown apart from the current work), false reopens it.
function changeFolder(library, id, { name, description, parentId, done }) {
  if (![undefined, true, false].includes(done)) throw new InputError('"done" must be true or false.');
  const folder = requireFolder(library, id);
  const newParentId = parentId === undefined ? folder.parentId : parentId;
  const newName = name === undefined ? folder.name : checkName(name);
  if (newParentId !== folder.parentId) checkPlace(library, folder.id, newParentId);
  requireFreeName(library, newParentId, newName, folder.id);
  if (name !== undefined && newName !== folder.name) Object.assign(folder, { name: newName, createdBy: 'user' });
  if (description !== undefined) Object.assign(folder, { description: checkDescription(description), descriptionBy: 'user' });
  folder.parentId = newParentId;
  // Marking it again keeps the first date
  if (done === true && !folder.doneAt) folder.doneAt = now();
  if (done === false) folder.doneAt = null;
}

// Its sessions and subfolders go to the parent. No transcript is deleted.
function deleteFolder(library, id) {
  const folder = requireFolder(library, id);
  const children = childrenOf(library, folder.id);
  const clash = children.find(child => findSibling(library, folder.parentId, child.name, folder.id));
  if (clash) throw new InputError(`The subfolder "${clash.name}" cannot move up, because a folder with that name is already there. Rename one of them first.`);
  children.forEach(child => { child.parentId = folder.parentId; });
  for (const entry of Object.values(library.sessions)) if (entry.folderId === folder.id) entry.folderId = folder.parentId;
  library.folders.splice(library.folders.indexOf(folder), 1);
}

// ---------- references ----------

function setWorkFolder(folder, reference) {
  if (reference.kind !== 'folder') throw new InputError('Only a folder on disk can be the work folder of new sessions.');
  folder.references.forEach(other => { other.isWorkFolder = other === reference; });
}

// A folder that the user adds or confirms lets Claude run there (claude-runner/allowedFolders.js), so it must not be
// one where Claude may never work. `whyNeverAllowed` is the guard of folderGuard.js, for the cockpit folder in use.
function requireAllowedFolder(reference, whyNeverAllowed) {
  if (reference.kind !== 'folder') return;
  const reason = whyNeverAllowed(reference.value);
  if (reason) throw new InputError(reason);
}

// A reference that Claude added during a sort becomes the user's: from then on it counts like one the user added
function confirmReference(folder, reference, { label, isWorkFolder, whyNeverAllowed = defaultGuard } = {}) {
  requireAllowedFolder(reference, whyNeverAllowed);
  reference.addedBy = 'user';
  if (label !== undefined) reference.label = checkLabel(label);
  if (isWorkFolder === true) setWorkFolder(folder, reference);
}

// `recognized` is { kind, value, repo } from recognizeReference. Adding again a reference that Claude added confirms it.
function addReference(library, folderId, recognized, { label, isWorkFolder = false, addedBy = 'user', whyNeverAllowed = defaultGuard } = {}) {
  const folder = requireFolder(library, folderId);
  const existing = folder.references.find(other => sameReference(other, recognized));
  if (existing && existing.addedBy === 'claude' && addedBy === 'user') {
    confirmReference(folder, existing, { label, isWorkFolder, whyNeverAllowed });
    return existing;
  }
  if (existing) throw new InputError('This folder already has this reference.');
  const reference = { id: newId('r'), ...recognized, label: checkLabel(label), isWorkFolder: false, addedBy };
  if (addedBy === 'user') requireAllowedFolder(reference, whyNeverAllowed);
  folder.references.push(reference);
  if (isWorkFolder === true) setWorkFolder(folder, reference);
  return reference;
}

function requireReference(folder, referenceId) {
  const reference = folder.references.find(({ id }) => id === referenceId);
  if (!reference) throw new InputError('This reference does not exist any more. Reload the page.');
  return reference;
}

// `confirm: true`, and making a reference the work folder, confirm it: from then on Claude may run there
// (claude-runner/allowedFolders.js)
function changeReference(library, folderId, referenceId, { isWorkFolder, label, confirm }, { whyNeverAllowed = defaultGuard } = {}) {
  if (![undefined, true, false].includes(isWorkFolder)) throw new InputError('"isWorkFolder" must be true or false.');
  if (![undefined, true, false].includes(confirm)) throw new InputError('"confirm" must be true or false.');
  const folder = requireFolder(library, folderId);
  const reference = requireReference(folder, referenceId);
  if (confirm === true || isWorkFolder === true) confirmReference(folder, reference, { label, isWorkFolder, whyNeverAllowed });
  else if (label !== undefined) reference.label = checkLabel(label);
  if (isWorkFolder === false) reference.isWorkFolder = false;
}

function removeReference(library, folderId, referenceId) {
  const folder = requireFolder(library, folderId);
  folder.references.splice(folder.references.indexOf(requireReference(folder, referenceId)), 1);
}

// ---------- sessions ----------

// Placed by the user: a sort never moves them again. Null is "Not sorted yet", which a sort may place again.
function moveSessions(library, sessionIds, folderId) {
  if (!Array.isArray(sessionIds) || !sessionIds.length) throw new InputError('"sessionIds" must list at least one session.');
  if (folderId !== null) requireFolder(library, folderId);
  const placedAt = now();
  for (const id of sessionIds.map(checkSessionId)) {
    Object.assign(entryOf(library, id), { folderId, placedBy: 'user', placedAt, placedInRun: null });
  }
}

// An empty text gives the about line back to Claude
function describeSessionByUser(library, sessionId, about) {
  if (typeof about !== 'string') throw new InputError('"about" must be a text.');
  const text = about.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_USER_ABOUT_LENGTH) throw new InputError(`The about line has at most ${MAX_USER_ABOUT_LENGTH} characters.`);
  const entry = entryOf(library, checkSessionId(sessionId));
  Object.assign(entry, text ? { about: text, aboutBy: 'user', describedAt: now() } : { about: null, aboutBy: null, describedAt: null });
}

module.exports = {
  checkSessionId, createFolder, changeFolder, deleteFolder, addReference, confirmReference, changeReference, removeReference, moveSessions,
  describeSessionByUser
};
