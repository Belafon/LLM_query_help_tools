// Everything about folders on disk: which ones may be deleted at all, and what is inside them.
const fs = require('fs/promises');
const path = require('path');
const { normalizePath, isInside } = require('./folderPaths');

const FOLDERS_AT_ONCE = 32;
const NOT_SEARCHED_FOR_LINKS = new Set(['node_modules', '.git', '.next', 'bin', 'obj', 'build', 'dist']);
const RENAME_TRIES = 4;
const RENAME_BACK_TRIES = 40;
const WAIT_BETWEEN_TRIES_MS = 250;

const isSamePath = (a, b) => normalizePath(a) === normalizePath(b);
const overlaps = (a, b) => isInside(a, b) || isInside(b, a);
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function exists(folder) {
  return fs.lstat(folder).then(() => true, error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

// ---------- which folders may be deleted ----------

// The real path must be the written one. Otherwise a link would lead to a folder somewhere else.
async function hasLinkInPath(folder, copyFolder) {
  const expected = path.join(await fs.realpath(copyFolder), path.relative(copyFolder, folder));
  return !isSamePath(await fs.realpath(folder), expected);
}

// Says why this folder must never be deleted, or null. `isGone` is for a copy whose folder does not exist any more.
async function findPlaceProblem(folder, { copyFolders = [], desktops = [] }, { isGone = false } = {}) {
  if (!path.isAbsolute(folder) || !isSamePath(path.resolve(folder), folder)) return 'This is not a full path';
  const copyFolder = copyFolders.find(candidate => isInside(folder, candidate) && !isSamePath(folder, candidate));
  if (!copyFolder) return 'It is not in a folder for repo copies';
  if (copyFolders.some(candidate => isInside(candidate, folder))) return 'It contains a folder for repo copies';
  if (desktops.some(desktop => overlaps(desktop.folder, folder))) return 'It belongs to a desktop';

  try {
    const existing = isGone ? path.dirname(folder) : folder;
    if (isGone && await exists(folder)) return 'The folder exists';
    if (!isGone && !(await fs.lstat(folder)).isDirectory()) return 'It is a link or a file';
    if (await hasLinkInPath(existing, copyFolder)) return 'A link in this path leads to another place';
    const realFolder = isGone ? folder : await fs.realpath(folder);
    for (const desktop of desktops) {
      const realDesktop = await fs.realpath(desktop.folder).catch(() => desktop.folder);
      if (overlaps(realDesktop, realFolder)) return 'It belongs to a desktop';
    }
  } catch (error) {
    return `The folder cannot be checked (${error.code || error.message})`;
  }
  // A main clone has the repo itself in .git. A copy has only a small file there.
  if (!isGone && (await fs.lstat(path.join(folder, '.git')).catch(() => null))?.isDirectory()) return 'It is a main clone';
  return null;
}

// ---------- what is inside ----------

// Links are listed, but never followed. Throws when a folder cannot be read, so that nothing is overlooked.
async function scanFolder(root, { isMeasured = false, skipFolder = () => false } = {}) {
  const found = { files: [], links: [], repos: [], sizeBytes: 0 };
  const waiting = [root];

  async function scanNext() {
    const folder = waiting.pop();
    const files = [];
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const entryPath = path.join(folder, entry.name);
      if (entry.name === '.git') found.repos.push(folder);
      if (entry.isSymbolicLink()) found.links.push(entryPath);
      else if (!entry.isDirectory()) files.push(entryPath);
      else if (!skipFolder(entry.name)) waiting.push(entryPath);
    }
    if (isMeasured) for (const file of files) found.sizeBytes += (await fs.lstat(file)).size;
    else found.files.push(...files);
  }

  while (waiting.length) await Promise.all(waiting.slice(-FOLDERS_AT_ONCE).map(scanNext));
  return found;
}

// Other copies can use the node_modules of a copy through a link, for example <copy>/src/<app>/node_modules.
// Searches only as deep as that, because it looks into all copies.
async function findLinksBetweenCopies(copyFolders, depth = 3) {
  const links = [];
  async function search(folder, level) {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async entry => {
      const entryPath = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) links.push({ path: entryPath, target: await fs.realpath(entryPath).catch(() => null) });
      else if (entry.isDirectory() && level < depth && !NOT_SEARCHED_FOR_LINKS.has(entry.name)) await search(entryPath, level + 1);
    }));
  }
  await Promise.all(copyFolders.map(folder => search(folder, 0)));
  return links.filter(link => link.target);
}

// ---------- before removing ----------

async function renameWithRetry(from, to, tries) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      if (attempt >= tries) throw error;
      await wait(WAIT_BETWEEN_TRIES_MS);
    }
  }
}

// Windows refuses to rename a folder while a program works in it or has one of its files open.
// So this finds programs that the list of processes does not show, before anything is deleted.
async function isFolderInUse(folder) {
  const otherName = `${folder}.cleanup-check-${process.pid}`;
  try {
    await renameWithRetry(folder, otherName, RENAME_TRIES);
  } catch {
    return true;
  }
  try {
    await renameWithRetry(otherName, folder, RENAME_BACK_TRIES);
  } catch (error) {
    throw new Error(`Nothing was deleted, but the folder is now called ${otherName} (${error.code}). Rename it back to ${folder}.`);
  }
  return false;
}

// unlink removes a link to a folder, and refuses a real folder
async function removeLinks(links) {
  const removed = [];
  const restore = async () => {
    for (const { link, target, type } of removed) await fs.symlink(target, link, type);
  };
  try {
    for (const link of links) {
      const target = await fs.readlink(link);
      const isFile = await fs.stat(link).then(stats => stats.isFile(), () => false);
      await fs.unlink(link);
      removed.push({ link, target, type: isFile ? 'file' : 'junction' });
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return { paths: links, restore };
}

module.exports = {
  isSamePath, exists, findPlaceProblem, scanFolder, findLinksBetweenCopies, isFolderInUse, removeLinks
};
