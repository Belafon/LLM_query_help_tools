// The library of Claude sessions: folders, where each session is placed, and the sort runs.
// It is one file, user_data/cockpit/sessions/library.json (git-ignored, because sessions contain company data),
// changed only through changeJson, so that a sort run and the page never overwrite each other.
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');
const { readJson, changeJson } = require('../work/jsonFiles');
const { InputError } = require('../work/taskSettings');

const VERSION = 1;
const MAX_NAME_LENGTH = 80;
const MAX_DEPTH = 6;
const MAX_DESCRIPTION_LENGTH = 2000;
const KEPT_RUNS = 20;

const libraryFile = cockpitDir => path.join(cockpitDir, 'sessions', 'library.json');

const newId = prefix => `${prefix}_${randomBytes(6).toString('hex')}`;

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Fills what an older or hand-edited file lacks, in place, so that the rest of the code needs no checks
function normalizeLibrary(content) {
  const library = content;
  library.version = VERSION;
  library.folders = (Array.isArray(library.folders) ? library.folders : []).filter(folder => isObject(folder) && typeof folder.id === 'string');
  for (const folder of library.folders) {
    folder.parentId = typeof folder.parentId === 'string' ? folder.parentId : null;
    folder.name = typeof folder.name === 'string' ? folder.name : folder.id;
    folder.description = typeof folder.description === 'string' ? folder.description : '';
    // When the user marked it as done. A done folder keeps its place, so that reopening puts it back there.
    // New folders are made with doneAt: null, because undo compares a folder with how it was saved.
    folder.doneAt = typeof folder.doneAt === 'string' && folder.doneAt ? folder.doneAt : null;
    folder.references = (Array.isArray(folder.references) ? folder.references : []).filter(reference => isObject(reference) && typeof reference.id === 'string');
  }
  library.sessions = isObject(library.sessions) ? library.sessions : {};
  for (const [id, entry] of Object.entries(library.sessions)) if (!isObject(entry)) delete library.sessions[id];
  library.runs = (Array.isArray(library.runs) ? library.runs : []).filter(isObject);
  return library;
}

const emptyLibrary = () => normalizeLibrary({});

// A damaged file is an error, so that nothing is decided from half of the data
function readLibrary(cockpitDir) {
  try {
    return normalizeLibrary(readJson(libraryFile(cockpitDir)) || {});
  } catch (error) {
    throw new Error(`The library file user_data/cockpit/sessions/library.json cannot be read: ${error.message}. Repair it or move it away.`);
  }
}

// `change` gets the library and may change it. Nothing is written when it throws or changes nothing.
function changeLibrary(cockpitDir, change) {
  const file = libraryFile(cockpitDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return changeJson(file, content => change(normalizeLibrary(content)));
}

function keepRuns(library) {
  library.runs = library.runs.slice(-KEPT_RUNS);
}

// ---------- folders ----------

const findFolder = (library, id) => library.folders.find(folder => folder.id === id) || null;

function requireFolder(library, id) {
  const folder = typeof id === 'string' ? findFolder(library, id) : null;
  if (!folder) throw new InputError('This folder does not exist any more. Reload the page.');
  return folder;
}

const childrenOf = (library, parentId) => library.folders.filter(folder => folder.parentId === parentId);

// From the top folder down to the parent. A loop in a hand-edited file stops the walk.
function ancestorsOf(library, folder) {
  const ancestors = [];
  const seen = new Set([folder.id]);
  for (let parent = findFolder(library, folder.parentId); parent && !seen.has(parent.id); parent = findFolder(library, parent.parentId)) {
    seen.add(parent.id);
    ancestors.unshift(parent);
  }
  return ancestors;
}

const pathOf = (library, folder) => [...ancestorsOf(library, folder), folder].map(({ name }) => name).join(' › ');

const depthOf = (library, folder) => ancestorsOf(library, folder).length + 1;

// The folder itself or the nearest folder above it that the user marked as done, or null. Everything below a done
// folder is finished work too.
const doneFolderOf = (library, folder) => [folder, ...ancestorsOf(library, folder).reverse()].find(each => each.doneAt) || null;

// The folder and everything below it
function subtreeIds(library, folderId) {
  const ids = new Set([folderId]);
  for (let added = true; added;) {
    added = false;
    for (const folder of library.folders) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id);
        added = true;
      }
    }
  }
  return ids;
}

// How many levels the folder and its subfolders take: 1 for a folder without subfolders
function heightOf(library, folderId, seen = new Set()) {
  if (seen.has(folderId)) return 0;
  seen.add(folderId);
  return 1 + Math.max(0, ...childrenOf(library, folderId).map(child => heightOf(library, child.id, seen)));
}

// Folders sort like a file explorer does: "Part 2" before "Part 10", without regard to case
const compareNames = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const sortFolders = folders => [...folders].sort((a, b) => compareNames(a.name, b.name) || a.id.localeCompare(b.id));

function checkName(value) {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH) throw new InputError(`A folder name has 1 to ${MAX_NAME_LENGTH} characters.`);
  return name;
}

function checkDescription(value) {
  if (typeof value !== 'string') throw new InputError('The description must be a text.');
  const description = value.trim();
  if (description.length > MAX_DESCRIPTION_LENGTH) throw new InputError(`A description has at most ${MAX_DESCRIPTION_LENGTH} characters.`);
  return description;
}

const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

const findSibling = (library, parentId, name, exceptId = null) =>
  childrenOf(library, parentId).find(folder => folder.id !== exceptId && sameName(folder.name, name)) || null;

function requireFreeName(library, parentId, name, exceptId = null) {
  if (findSibling(library, parentId, name, exceptId)) throw new InputError(`A folder named "${name}" is already there. Choose another name.`);
}

// `parentId` null is the top of the library
function checkPlace(library, folderId, parentId) {
  if (parentId === null) return null;
  const parent = requireFolder(library, parentId);
  if (folderId && subtreeIds(library, folderId).has(parent.id)) throw new InputError('A folder cannot go into itself or into one of its subfolders.');
  const height = folderId ? heightOf(library, folderId) : 1;
  if (depthOf(library, parent) + height > MAX_DEPTH) throw new InputError(`The library has at most ${MAX_DEPTH} levels of folders.`);
  return parent;
}

// ---------- sessions ----------

// A session without an entry, without a folder or in a folder that is gone is not sorted yet
function folderOfSession(library, sessionId) {
  const entry = library.sessions[sessionId];
  return entry && entry.folderId && findFolder(library, entry.folderId) ? entry.folderId : null;
}

const isUnsorted = (library, sessionId) => folderOfSession(library, sessionId) === null;

function entryOf(library, sessionId) {
  library.sessions[sessionId] = library.sessions[sessionId] || { folderId: null, placedBy: null, placedAt: null, placedInRun: null };
  return library.sessions[sessionId];
}

module.exports = {
  MAX_DEPTH, MAX_NAME_LENGTH, libraryFile, newId, emptyLibrary, readLibrary, changeLibrary, normalizeLibrary, keepRuns,
  findFolder, requireFolder, childrenOf, ancestorsOf, pathOf, depthOf, doneFolderOf, subtreeIds, heightOf, compareNames, sortFolders,
  checkName, checkDescription, sameName, findSibling, requireFreeName, checkPlace, folderOfSession, isUnsorted, entryOf
};
