// The folder browser of the page ("Browse…" for references) and "Open" in Explorer or the file manager.
// Works on Windows (drive letters) and Linux (/ and the home folder).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { InputError } = require('../work/taskSettings');
const { toLocalPath } = require('./references');
const { pathKey } = require('./context');

const LISTED_LAST = new Set(['node_modules', '.git']);
const MAX_ENTRIES = 2000;
const MAX_KNOWN = 30;
const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DRIVE_CHECK_MS = 1000;

const compareNames = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// Checks of drives that have not answered yet, per stat function and drive. A disconnected network drive can take
// very long to answer, and every waiting check holds one of the few threads that Node has for files. A new Browse
// dialog therefore waits for the check that is already going on instead of starting one more.
const pendingChecks = new WeakMap();

function isDrive(root, stat) {
  if (!pendingChecks.has(stat)) pendingChecks.set(stat, new Map());
  const pending = pendingChecks.get(stat);
  if (!pending.has(root)) {
    const check = Promise.resolve().then(() => stat(root)).then(stats => stats.isDirectory(), () => false);
    pending.set(root, check);
    check.finally(() => pending.delete(root));
  }
  return pending.get(root);
}

// A drive that does not answer in time is left out, so that it cannot stall the dialog
function answerInTime(check, timeoutMs) {
  return Promise.race([check, new Promise(resolve => { setTimeout(resolve, timeoutMs, false).unref(); })]);
}

// Windows: the drives that exist, all checked at the same time. Linux and others: / and the home folder.
// `stat` and `timeoutMs` are only given in tests.
async function listRoots(platform = process.platform, { stat = fs.promises.stat, timeoutMs = DRIVE_CHECK_MS } = {}) {
  if (platform !== 'win32') return [{ name: '/', path: '/' }, { name: 'Home', path: os.homedir() }];
  const drives = await Promise.all(DRIVE_LETTERS.map(async letter => {
    const root = `${letter}:\\`;
    return (await answerInTime(isDrive(root, stat), timeoutMs)) ? { name: `${letter}:`, path: root } : null;
  }));
  return drives.filter(Boolean);
}

function requireAbsolute(value) {
  if (typeof value !== 'string' || !value.trim()) throw new InputError('"path" is missing.');
  const resolved = path.resolve(toLocalPath(value.trim()));
  if (!path.isAbsolute(toLocalPath(value.trim()))) throw new InputError('The path must be a full path, for example one that starts with a drive letter or /.');
  return resolved;
}

// Folders first, then files, by name; node_modules and .git last, because they are rarely wanted
function sortEntries(entries) {
  const rank = entry => (LISTED_LAST.has(entry.name) ? 2 : 0) + (entry.isFolder ? 0 : 1);
  return entries.sort((a, b) => rank(a) - rank(b) || compareNames(a.name, b.name));
}

async function listFolder(value, withFiles) {
  const folder = requireAbsolute(value);
  const stats = await fs.promises.stat(folder).catch(() => null);
  if (!stats) throw new InputError(`${folder} does not exist on this PC.`);
  if (!stats.isDirectory()) throw new InputError(`${folder} is a file, not a folder.`);
  let dirents;
  try {
    dirents = await fs.promises.readdir(folder, { withFileTypes: true });
  } catch (error) {
    throw new InputError(`${folder} cannot be read: ${error.code || error.message}.`);
  }
  // A link to a folder counts as a folder
  const entries = await Promise.all(dirents.map(async dirent => {
    const entryPath = path.join(folder, dirent.name);
    const isFolder = dirent.isDirectory() || (dirent.isSymbolicLink() && await fs.promises.stat(entryPath).then(target => target.isDirectory(), () => false));
    return { name: dirent.name, path: entryPath, isFolder };
  }));
  const parent = path.dirname(folder);
  return {
    path: folder,
    parent: parent === folder ? null : parent,
    entries: sortEntries(entries.filter(entry => entry.isFolder || withFiles)).slice(0, MAX_ENTRIES)
  };
}

// Folders where sessions ran, the newest first, and the desktop folders of the workspaces
function listKnownFolders(sessions, desktopFolders) {
  const known = new Map();
  const add = folder => {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return;
    const resolved = path.resolve(folder);
    if (!known.has(pathKey(resolved)) && fs.statSync(resolved, { throwIfNoEntry: false })?.isDirectory()) {
      known.set(pathKey(resolved), { name: path.basename(resolved) || resolved, path: resolved });
    }
  };
  desktopFolders.forEach(add);
  [...sessions].sort((a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || ''))).forEach(session => add(session.cwd));
  return [...known.values()].slice(0, MAX_KNOWN);
}

// ---------- opening in Explorer or the file manager ----------

// Only these programs are ever started, with the path as their single argument, and without a shell
function fileManagerCommand(target, isFolder, platform = process.platform) {
  if (platform === 'win32') return isFolder ? ['explorer.exe', [target]] : ['explorer.exe', ['/select,', target]];
  if (platform === 'darwin') return isFolder ? ['open', [target]] : ['open', ['-R', target]];
  return ['xdg-open', [isFolder ? target : path.dirname(target)]];
}

function startFileManager(command, args) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, { windowsHide: false }, () => {});
    // Explorer ends with code 1 even when it opened the window, so only a failed start is an error
    child.once('error', error => reject(new Error(`${command} could not be started: ${error.code || error.message}`)));
    child.once('spawn', () => resolve());
  });
}

async function openInFileManager(value, { platform = process.platform, start = startFileManager } = {}) {
  const target = requireAbsolute(value);
  const stats = await fs.promises.stat(target).catch(() => null);
  if (!stats) throw new InputError(`${target} does not exist on this PC.`);
  const [command, args] = fileManagerCommand(target, stats.isDirectory(), platform);
  await start(command, args);
  return { ok: true };
}

module.exports = { listRoots, listFolder, listKnownFolders, openInFileManager, fileManagerCommand };
