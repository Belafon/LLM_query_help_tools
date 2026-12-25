// Pure functions that put the results of a sort run into the library: the rules that need no Claude, Claude's
// answers after a strict check, and the undo of a whole run. They run inside changeLibrary, on the current file.
// Nothing here renames, moves or describes a folder of the user, or moves a session that the user placed.
const path = require('path');
const { idsOf, isTaskKey } = require('../work/taskKeys');
const {
  MAX_DEPTH, MAX_NAME_LENGTH, newId, findFolder, depthOf, childrenOf, findSibling, isUnsorted, entryOf
} = require('./library');
const { KINDS, isBranchName, sameReference } = require('./references');
const { findSessionTasks } = require('./sessionViews');
const { isNetworkPath } = require('./folderGuard');

const MAX_ABOUT_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 600;
const MAX_REFERENCE_LENGTH = 500;
const MAX_KEY_LENGTH = 40;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim() !== '';
const oneLine = value => value.replace(/\s+/g, ' ').trim();
const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);
const listOf = value => (Array.isArray(value) ? value : []);

// ---------- rules, no Claude ----------

// A session linked to a task of My work, or about a task as the page shows it (findSessionTasks: no PR numbers, years
// or ports), goes to the one folder that has the task as a reference. With two such folders it is left to Claude.
// `facts` are readCockpitFacts(): the links to tasks of My work and the check for task numbers.
function applyRules(library, sessions, { findLinkedTask, isTaskNumber }, { runId, now }) {
  const foldersByTask = new Map();
  for (const folder of library.folders) {
    for (const reference of folder.references.filter(({ kind }) => kind === 'task')) {
      foldersByTask.set(reference.value, new Set([...(foldersByTask.get(reference.value) || []), folder.id]));
    }
  }
  let placed = 0;
  for (const session of sessions.filter(({ id }) => isUnsorted(library, id))) {
    const linked = findLinkedTask(session.id);
    const numbers = [...(linked && isTaskKey(linked.key) ? idsOf(linked.key) : []), ...findSessionTasks(session, isTaskNumber)];
    const folderIds = new Set(numbers.flatMap(number => [...(foldersByTask.get(String(number)) || [])]));
    if (folderIds.size !== 1) continue;
    Object.assign(entryOf(library, session.id), { folderId: [...folderIds][0], placedBy: 'rule', placedAt: now, placedInRun: runId });
    placed += 1;
  }
  return placed;
}

// ---------- checks of Claude's answers ----------

const VALUE_CHECKS = {
  task: value => /^\d{1,7}$/.test(value),
  pullRequest: value => /^\d{1,7}$/.test(value),
  branch: isBranchName,
  url: value => /^https?:\/\/\S+$/i.test(value),
  // Only by their form, never on disk: a path that Claude took from a transcript could name another computer, and
  // looking at it would open a network connection there while the library is locked. Claude's references grant
  // nothing until the user confirms them.
  folder: value => path.isAbsolute(value) && !isNetworkPath(value),
  file: value => path.isAbsolute(value) && !isNetworkPath(value)
};

// Unusable references are left out. They are details, so they do not count as problems.
function readReferences(items, runId) {
  return listOf(items).filter(isObject).map(({ kind, value }) => ({ kind, value: typeof value === 'string' ? value.trim().replace(/^#/, '') : '' }))
    .filter(({ kind, value }) => KINDS.includes(kind) && value && value.length <= MAX_REFERENCE_LENGTH && VALUE_CHECKS[kind](value))
    .map(({ kind, value }) => ({ id: newId('r'), kind, value, repo: null, label: null, isWorkFolder: false, addedBy: 'claude', addedInRun: runId }));
}

function addReferences(folder, references) {
  let added = 0;
  for (const reference of references) {
    if (folder.references.some(other => sameReference(other, reference))) continue;
    folder.references.push(reference);
    added += 1;
  }
  return added;
}

const readName = value => (isText(value) ? oneLine(value) : '');

// Where a new folder goes: undefined while its parent is a new folder not made yet, else null (top), an id or false
function resolveParent(library, item, keyToId, waitingKeys) {
  const hasId = item.parentId !== null && item.parentId !== undefined;
  const hasKey = item.parentKey !== null && item.parentKey !== undefined;
  if (hasId && hasKey) return false;
  if (hasId) return typeof item.parentId === 'string' && findFolder(library, item.parentId) ? item.parentId : false;
  if (!hasKey) return null;
  if (keyToId.has(item.parentKey)) return keyToId.get(item.parentKey);
  return waitingKeys.has(item.parentKey) ? undefined : false;
}

function createFolder(library, item, parentId, { runId, now }) {
  const name = readName(item.name);
  if (!name || name.length > MAX_NAME_LENGTH) return { problem: `a new folder has no usable name ("${shorten(String(item.name || ''), 40)}")` };
  if (parentId && depthOf(library, findFolder(library, parentId)) >= MAX_DEPTH) return { problem: `the folder "${name}" would be deeper than ${MAX_DEPTH} levels` };
  // Claude may name an existing folder again. Then that one is used, unchanged.
  const existing = findSibling(library, parentId, name);
  if (existing) return { id: existing.id, created: false };
  const folder = {
    id: newId('f'), parentId, name,
    description: shorten(isText(item.description) ? item.description.trim() : '', MAX_DESCRIPTION_LENGTH), descriptionBy: 'claude',
    createdBy: 'claude', createdAt: now, createdInRun: runId, doneAt: null, references: readReferences(item.references, runId)
  };
  library.folders.push(folder);
  return { id: folder.id, created: true };
}

// Makes the new folders of an answer, parents first. Returns their ids by key, the number made and the problems.
function addNewFolders(library, items, context) {
  const keyToId = new Map();
  const problems = [];
  let created = 0;
  const seenKeys = new Set();
  const pending = [];
  for (const item of listOf(items)) {
    const key = isObject(item) && isText(item.key) && item.key.length <= MAX_KEY_LENGTH ? item.key : null;
    if (!key || seenKeys.has(key)) {
      problems.push('a new folder has no key or the same key as another one');
      continue;
    }
    seenKeys.add(key);
    pending.push(item);
  }
  for (let isProgress = true; isProgress && pending.length;) {
    isProgress = false;
    const waitingKeys = new Set(pending.map(({ key }) => key));
    for (const item of [...pending]) {
      const parentId = resolveParent(library, item, keyToId, waitingKeys);
      if (parentId === undefined) continue;
      pending.splice(pending.indexOf(item), 1);
      waitingKeys.delete(item.key);
      isProgress = true;
      if (parentId === false) {
        problems.push(`the parent of the new folder "${readName(item.name)}" is unknown`);
        continue;
      }
      const result = createFolder(library, item, parentId, context);
      if (result.problem) problems.push(result.problem);
      else keyToId.set(item.key, result.id);
      if (result.created) created += 1;
    }
  }
  pending.forEach(item => problems.push(`the new folder "${readName(item.name)}" is inside itself`));
  return { keyToId, created, problems };
}

// The first answer of a run with an empty or small library: only folders, no placements yet
function applyStructure(library, answer, context) {
  if (!isObject(answer) || !Array.isArray(answer.folders)) return { created: 0, problems: ['Claude\'s proposal of folders was not in the expected form'] };
  const { created, problems } = addNewFolders(library, answer.folders, context);
  return { created, problems };
}

function readAbout(value) {
  if (!isText(value)) return null;
  return shorten(oneLine(value), MAX_ABOUT_LENGTH);
}

// Where one placement goes, or null when it is not usable
function targetOf(library, placement, keyToId) {
  const hasId = isText(placement.folderId);
  const hasKey = isText(placement.newFolderKey);
  if (hasId === hasKey) return null;
  if (hasId) return findFolder(library, placement.folderId) ? placement.folderId : null;
  return keyToId.get(placement.newFolderKey) || null;
}

// One part of a run. `sessionIds` are the sessions that were asked about; any other id in the answer is ignored.
// A session whose answer is unusable stays unsorted and counts as a problem.
function applyPlacement(library, answer, { sessionIds, runId, now }) {
  // The sessions count as unusable. `problems` are only about folders.
  if (!isObject(answer)) return { placed: 0, created: 0, unusable: sessionIds.length, problems: [] };
  const context = { runId, now };
  const { keyToId, created, problems } = addNewFolders(library, answer.newFolders, context);

  for (const item of listOf(answer.newReferences).filter(isObject)) {
    const folder = typeof item.folderId === 'string' ? findFolder(library, item.folderId) : null;
    // Claude adds references only to its own folders. The folders of the user stay as the user made them.
    if (folder && folder.createdBy === 'claude') addReferences(folder, readReferences([item], runId));
  }

  const asked = new Set(sessionIds);
  const answered = new Set();
  let placed = 0;
  let placedByUser = 0;
  for (const placement of listOf(answer.placements).filter(isObject)) {
    const id = placement.sessionId;
    if (!asked.has(id) || answered.has(id)) continue;
    answered.add(id);
    const folderId = targetOf(library, placement, keyToId);
    const about = readAbout(placement.about);
    if (!folderId || !about) continue;
    // The user may have placed it while Claude was thinking
    if (!isUnsorted(library, id)) {
      placedByUser += 1;
      continue;
    }
    const entry = entryOf(library, id);
    Object.assign(entry, { folderId, placedBy: 'claude', placedAt: now, placedInRun: runId });
    if (entry.aboutBy !== 'user') Object.assign(entry, { about, aboutBy: 'claude', describedAt: now, describedInRun: runId });
    placed += 1;
  }
  return { placed, created, unusable: sessionIds.length - placed - placedByUser, problems };
}

// ---------- tidying and undo ----------

// A folder of the run that the user has not touched: Claude made, named and described it, and gave all its references.
// A folder that the user marked as done is touched too.
const isUntouchedRunFolder = (folder, runId) => folder.createdInRun === runId && folder.createdBy === 'claude'
  && folder.descriptionBy === 'claude' && !folder.doneAt && folder.references.every(({ addedBy }) => addedBy === 'claude');

const hasSessions = (library, folderId) => Object.values(library.sessions).some(entry => entry.folderId === folderId);

// Removes folders of the run that stayed empty, the deepest first. Returns how many.
function removeEmptyRunFolders(library, runId) {
  let removed = 0;
  for (let isProgress = true; isProgress;) {
    isProgress = false;
    for (const folder of [...library.folders]) {
      if (!isUntouchedRunFolder(folder, runId) || childrenOf(library, folder.id).length || hasSessions(library, folder.id)) continue;
      library.folders.splice(library.folders.indexOf(folder), 1);
      removed += 1;
      isProgress = true;
    }
  }
  return removed;
}

// Its placements go back to "Not sorted yet", its about lines and references go away, and its folders are removed
// when they are empty and the user has not changed them. What the user did since stays.
function undoRun(library, runId, now) {
  let unplaced = 0;
  for (const [id, entry] of Object.entries(library.sessions)) {
    if (entry.placedInRun === runId && (entry.placedBy === 'claude' || entry.placedBy === 'rule')) {
      Object.assign(entry, { folderId: null, placedBy: null, placedAt: null, placedInRun: null });
      unplaced += 1;
    }
    if (entry.describedInRun === runId && entry.aboutBy === 'claude') Object.assign(entry, { about: null, aboutBy: null, describedAt: null, describedInRun: null });
    if (!entry.folderId && !entry.placedBy && !entry.about) delete library.sessions[id];
  }
  for (const folder of library.folders) {
    folder.references = folder.references.filter(reference => !(reference.addedInRun === runId && reference.addedBy === 'claude'));
  }
  const removedFolders = removeEmptyRunFolders(library, runId);
  const run = library.runs.find(({ id }) => id === runId);
  if (run) run.undoneAt = now;
  return { unplaced, removedFolders };
}

module.exports = { applyRules, applyStructure, applyPlacement, removeEmptyRunFolders, undoRun, readReferences };
