// Reads only folder names and a few small git files, so it stays fast even with many large repo copies.
const fs = require('fs/promises');
const path = require('path');
const { normalizePath } = require('./folderPaths');

async function readText(filePath) {
  return fs.readFile(filePath, 'utf8').catch(() => '');
}

const withForwardSlashes = value => value.replace(/\\/g, '/');

// In a worktree .git is a file that points to the real git folder
async function findGitFolder(copyPath, isMainClone) {
  if (isMainClone) return path.join(copyPath, '.git');
  const pointer = (await readText(path.join(copyPath, '.git'))).match(/^gitdir:\s*(.+)$/m);
  return pointer ? path.resolve(copyPath, pointer[1].trim()) : copyPath;
}

async function readBranch(gitFolder) {
  const head = (await readText(path.join(gitFolder, 'HEAD'))).match(/^ref:\s*refs\/heads\/(.+)$/m);
  return head ? head[1].trim() : null;
}

// Null when the copy shows a single commit, or when there is no repo copy
async function readBranchOfCopy(copyPath) {
  return readBranch(await findGitFolder(copyPath, false));
}

async function readRemoteUrl(commonFolder) {
  const config = await readText(path.join(commonFolder, 'config'));
  const origin = config.match(/\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m);
  return origin ? origin[1].trim() : null;
}

async function readSubmodules(copyPath) {
  const sections = (await readText(path.join(copyPath, '.gitmodules'))).split(/^\s*\[submodule /m).slice(1);
  const valueOf = (section, name) => ((section.match(new RegExp(`^\\s*${name}\\s*=\\s*(.+)$`, 'm')) || [])[1] || '').trim();
  return sections
    .map(section => ({ path: valueOf(section, 'path'), remoteUrl: valueOf(section, 'url').replace(/\/+$/, '') }))
    .filter(submodule => submodule.path);
}

async function describeEntry(folder, entry) {
  const other = { name: entry.name, isRepoCopy: false, branch: null, remoteUrl: null };
  if (!entry.isDirectory()) return other;
  const entryPath = path.join(folder, entry.name);
  const git = await fs.stat(path.join(entryPath, '.git')).catch(() => null);
  if (!git) return other;

  const isMainClone = git.isDirectory();
  const gitFolder = await findGitFolder(entryPath, isMainClone);
  const commonFolder = path.join(gitFolder, (await readText(path.join(gitFolder, 'commondir'))).trim());
  const [branch, remoteUrl, submodules] = await Promise.all([readBranch(gitFolder), readRemoteUrl(commonFolder), readSubmodules(entryPath)]);
  return {
    name: entry.name,
    isRepoCopy: true,
    branch,
    remoteUrl,
    path: withForwardSlashes(entryPath),
    isMainClone,
    mainClonePath: withForwardSlashes(path.dirname(commonFolder)),
    submodules
  };
}

async function listFolder(folder) {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  return Promise.all(entries.map(entry => describeEntry(folder, entry)));
}

// `entries` are the possible leftovers in the folders for copies. `copies` are all repo copies, also those in desktop folders.
async function listEntries(copyFolders = [], desktopFolders = []) {
  const unreadableFolders = [];
  const [perCopyFolder, perDesktopFolder] = await Promise.all([
    // A drive can be disconnected. The rest of the page still makes sense then.
    Promise.all(copyFolders.map(folder => listFolder(folder).catch(() => {
      unreadableFolders.push(folder);
      return [];
    }))),
    Promise.all(desktopFolders.map(folder => listFolder(folder).catch(() => [])))
  ]);
  const copies = [...perCopyFolder, ...perDesktopFolder].flat().filter(entry => entry.isRepoCopy);
  return {
    // A main clone is used for many tasks, so it is never a leftover of one
    entries: perCopyFolder.flat().filter(entry => !entry.isMainClone),
    copies: [...new Map(copies.map(copy => [normalizePath(copy.path), copy])).values()],
    unreadableFolders
  };
}

module.exports = { listEntries, readBranchOfCopy };
