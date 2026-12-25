// Claude may only run in the desktop folders of the workspaces and in copies of their repos.
// The folder with the shared skills can only be given to a session in addition.
// Two narrow additions for the Sessions page:
// - A folder that the user made the work folder of a library folder may be the folder of new sessions, and other
//   folders that the user added to the library may be given in addition. References that Claude added during a sort
//   grant nothing until the user confirms them, because Claude made them from transcripts, which are data.
//   Folders where Claude may never work (backend/sessions/folderGuard.js) are refused also when the library names
//   them, and these rules compare case-sensitively on Linux, where Notes and notes are two folders.
// - An existing session may be opened in the folder that its own transcript names.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { listWorkspaces, readWorkspaceConfig } = require('../backend/work/workspaceFiles');
const { listEntries } = require('../backend/work/copiesOnDisk');
const { repoNameByRemoteUrl } = require('../backend/work/taskModel');
const { isInside, normalizePath } = require('../backend/work/folderPaths');
const { readJson } = require('../backend/work/jsonFiles');
const { whyNeverAllowed, isInsideFolder } = require('../backend/sessions/folderGuard');
const { transcriptPath } = require('./transcript');
const { isUuid } = require('./uuid');

const FIRST_LINES_WITH_CWD = 50;

async function readConfigs(cockpitDir) {
  const workspaces = await listWorkspaces(cockpitDir);
  // A damaged file must not block the other workspaces
  const configs = await Promise.all(workspaces.map(({ id }) => readWorkspaceConfig(cockpitDir, id).catch(() => null)));
  return configs.filter(Boolean);
}

async function isInRepoCopy(folder, { copyFolders = [], repos = [] }) {
  const parents = copyFolders.filter(parent => isInside(folder, parent));
  const { copies } = await listEntries(parents);
  return copies.some(copy => isInside(folder, copy.path) && repoNameByRemoteUrl(copy.remoteUrl, repos));
}

function isExistingFolder(folder) {
  return fs.promises.stat(folder).then(stats => stats.isDirectory(), () => false);
}

// The folder references that the user added or confirmed in the library of sessions. `isNeverAllowed` leaves out
// what a damaged or hand-edited file must not grant: the home folder, a drive, Claude's folder, the app's data.
function readLibraryFolders(cockpitDir, isNeverAllowed) {
  let library = null;
  try {
    library = readJson(path.join(cockpitDir, 'sessions', 'library.json'));
  } catch {
    // A damaged library grants nothing
  }
  const folders = library && Array.isArray(library.folders) ? library.folders : [];
  const references = folders.flatMap(folder => (folder && Array.isArray(folder.references) ? folder.references : []))
    .filter(reference => reference && reference.kind === 'folder' && reference.addedBy === 'user' && typeof reference.value === 'string'
      && path.isAbsolute(reference.value) && !isNeverAllowed(reference.value));
  return {
    workFolders: references.filter(reference => reference.isWorkFolder === true).map(reference => reference.value),
    userFolders: references.map(reference => reference.value)
  };
}

// Paths are compared without regard to case on Windows only
const samePath = (a, b) => (process.platform === 'win32' ? normalizePath(a) === normalizePath(b) : path.resolve(a) === path.resolve(b));

// The folder that the transcript recorded first, or null
async function readRecordedFolder(filePath) {
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  try {
    let count = 0;
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      count += 1;
      if (count > FIRST_LINES_WITH_CWD) return null;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry.cwd === 'string') return entry.cwd;
      } catch {
        // An unfinished line says nothing
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    input.destroy();
  }
}

async function isFolderOfSession(folder, sessionId, projectsDir) {
  if (!projectsDir || !isUuid(sessionId)) return false;
  const recorded = await readRecordedFolder(transcriptPath(projectsDir, folder, sessionId));
  return Boolean(recorded) && samePath(recorded, folder);
}

// `projectsDir` is Claude's folder of transcripts, for opening an existing session in its own folder.
// `configDir` and `homeDir` are only given in tests; by default they are Claude's folder and the home folder.
function createFolderCheck(cockpitDir, { projectsDir = null, configDir, homeDir } = {}) {
  const isNeverAllowed = folder => whyNeverAllowed(folder, { cockpitDir, configDir, homeDir }) !== null;
  return async function isAllowedFolder(value, { isAdditional = false, sessionId = null } = {}) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return false;
    // Resolves ".." first, so that a path cannot leave an allowed folder
    const folder = path.resolve(value);
    if (!await isExistingFolder(folder)) return false;
    const configs = await readConfigs(cockpitDir);
    if (configs.some(({ desktops = [] }) => desktops.some(desktop => isInside(folder, desktop.folder)))) return true;
    if (isAdditional && configs.some(({ skillsFolder }) => skillsFolder && isInside(folder, skillsFolder))) return true;
    // A folder of the library also must not open the app's data or Claude's folder that lie inside it
    if (!isNeverAllowed(folder)) {
      const { workFolders, userFolders } = readLibraryFolders(cockpitDir, isNeverAllowed);
      if ((isAdditional ? userFolders : workFolders).some(allowed => isInsideFolder(folder, allowed))) return true;
    }
    if (!isAdditional && sessionId && await isFolderOfSession(folder, sessionId, projectsDir)) return true;
    return (await Promise.all(configs.map(config => isInRepoCopy(folder, config)))).some(Boolean);
  };
}

module.exports = { createFolderCheck };
