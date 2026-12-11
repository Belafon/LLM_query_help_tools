// Reads what is in a repo copy and nowhere else. The check does it to find what would be lost,
// and the deletion does it once more directly before, to notice what changed in the meantime.
const fs = require('fs/promises');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const git = require('./cleanupGit');
const { scanFolder } = require('./cleanupFolders');
const { normalizePath } = require('./folderPaths');

// Ignored by git, and made again by a build, an installation or a test run
const OUTPUT_FOLDERS = new Set(['node_modules', 'bin', 'obj', 'build', 'dist', 'publish', 'generated', '.next', '.turbo', '.vs', 'coverage',
  'test-results', 'testresults', 'playwright-report', 'logs', 'run-logs']);
const OUTPUT_FILES = /(\.tsbuildinfo|\.log|^next-env\.d\.ts|^fodyweavers\.xsd)$/i;

const isOutput = name => name.split('/').some((part, index, parts) =>
  index < parts.length - 1 && OUTPUT_FOLDERS.has(part.toLowerCase())) || OUTPUT_FILES.test(path.posix.basename(name));

async function listIgnoredFiles(folder, ignored) {
  const perEntry = await Promise.all(ignored.filter(name => !isOutput(name)).map(async name => {
    if (!name.endsWith('/')) return [name];
    // The folder itself can be a link. Only the link would be deleted.
    if ((await fs.lstat(path.join(folder, name.slice(0, -1)))).isSymbolicLink()) return [];
    const { files } = await scanFolder(path.join(folder, name), { skipFolder: part => OUTPUT_FOLDERS.has(part.toLowerCase()) });
    return files.map(file => path.relative(folder, file).replace(/\\/g, '/'));
  }));
  // Sorted, because the folders are read at the same time and answer in any order
  return perEntry.flat().filter(name => !OUTPUT_FILES.test(path.posix.basename(name))).sort();
}

// A map from the name to size and time, because a changed file can change again after the user confirmed its loss
async function readFileVersions(folder, names) {
  return new Map(await Promise.all(names.map(async name => {
    const stats = await fs.lstat(path.join(folder, name)).catch(() => null);
    return [name, stats ? `${stats.size} ${stats.mtimeMs}` : 'missing'];
  })));
}

async function readRepoFolder(folder) {
  const { gitFolder, commonFolder, commit, isWorktree } = await git.describeWorkingFolder(folder);
  const [tracked, status, history, refs] = await Promise.all([
    git.readTrackedFiles(folder),
    git.readStatus(folder),
    git.readHeadHistory(gitFolder),
    // The branches of a worktree are in the main clone and stay there
    isWorktree ? [] : git.readRefs(gitFolder, 'refs/heads', 'refs/tags', 'refs/stash')
  ]);
  const ignored = await listIgnoredFiles(folder, status.ignored);
  const names = [...status.changed, ...tracked.hiddenFromStatus].map(file => file.path);
  return {
    folder, isRepo: true, gitFolder, commonFolder, isWorktree, commit, history, refs, tracked,
    changed: status.changed, untracked: status.untracked, ignored,
    versions: await readFileVersions(folder, [...names, ...status.untracked, ...ignored])
  };
}

// The folder of a submodule that was not set up. Git says nothing about the files in it.
async function readOtherFolder(folder) {
  const { files } = await scanFolder(folder).catch(error => {
    if (error.code === 'ENOENT') return { files: [] };
    throw error;
  });
  return { folder, isRepo: false, changed: [], versions: await readFileVersions(folder, files.map(file => path.relative(folder, file))) };
}

const readContent = (folder, { isRepo }) => (isRepo ? readRepoFolder(folder) : readOtherFolder(folder));

// `contents` are the answers of readContent. `removedLinks` are links that the clean-up itself has removed since then.
async function hasChanged(contents, removedLinks) {
  const removed = new Set(removedLinks.map(normalizePath));
  const comparableOf = ({ folder, commit, history, refs, changed, versions }) => {
    const isLeft = name => !name.split(/[\\/]/).some((part, index, parts) => removed.has(normalizePath(path.join(folder, ...parts.slice(0, index + 1)))));
    return {
      commit, history, refs,
      changed: changed.filter(file => isLeft(file.path)).map(file => file.line),
      versions: new Map([...versions].filter(([name]) => isLeft(name)))
    };
  };
  const now = await Promise.all(contents.map(content => readContent(content.folder, content)));
  return !isDeepStrictEqual(now.map(comparableOf), contents.map(comparableOf));
}

module.exports = { readContent, readFileVersions, hasChanged };
