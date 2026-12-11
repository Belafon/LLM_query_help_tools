// Git commands for the clean-up. The reading ones never fetch and never take a lock that could disturb other work.
const fs = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { normalizePath } = require('./folderPaths');

const READ_TIMEOUT_MS = 60 * 1000;
const REMOVE_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_OUTPUT_BYTES = 200 * 1024 * 1024;
const HAS_LONG_PATHS = 'core.longpaths=true';
// Without this setting, a status could start git's file watcher, which keeps running and uses the folder
const NO_FILE_WATCHER = 'core.fsmonitor=false';
const UNFINISHED_WORK = {
  'rebase-merge': 'rebase', 'rebase-apply': 'rebase', MERGE_HEAD: 'merge', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert', BISECT_LOG: 'bisect'
};

// Variables such as GIT_DIR would send a command to another repo
function gitEnvironment() {
  const inherited = Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name));
  return { ...Object.fromEntries(inherited), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
}

function runGit(args, { input = '', timeout = READ_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const options = { env: gitEnvironment(), timeout, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES };
    const child = execFile('git', ['-c', NO_FILE_WATCHER, '-c', HAS_LONG_PATHS, ...args], options, (error, output, errorOutput) => {
      if (error) reject(Object.assign(new Error((errorOutput || error.message).trim()), { code: error.code }));
      else resolve(output);
    });
    // Git can end before it has read everything. Its exit code says whether that was an error.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const inFolder = (folder, args, options) => runGit(['-C', folder, ...args], options);
// The repo of a submodule names a working folder that may be gone. These commands need none, so any existing folder is fine.
const inRepo = (gitFolder, args, options) => runGit([`--git-dir=${gitFolder}`, `--work-tree=${gitFolder}`, ...args], options);
const changeRepo = (gitFolder, args, options) => runGit([`--git-dir=${gitFolder}`, ...args], options);
const splitOutput = (output, separator = '\0') => output.split(separator).filter(Boolean);

// ---------- one repo ----------

async function readRemoteUrl(gitFolder) {
  return (await inRepo(gitFolder, ['config', '--default', '', '--get', 'remote.origin.url'])).trim();
}

async function readRefs(gitFolder, ...patterns) {
  const lines = splitOutput(await inRepo(gitFolder, ['for-each-ref', '--format=%(refname)%09%(objectname)', ...patterns]), '\n');
  return lines.map(line => line.split('\t')).map(([name, commit]) => ({ name, commit }));
}

// Null when a single commit is checked out
async function readCurrentBranch(gitFolder) {
  const head = (await fs.readFile(path.join(gitFolder, 'HEAD'), 'utf8')).match(/^ref: refs\/heads\/(.+)$/m);
  return head ? head[1].trim() : null;
}

// A stash knows on which branch, or on which commit, it was made. Read as a log, because "git stash" needs a working folder.
async function readStashes(gitFolder) {
  if (!(await readRefs(gitFolder, 'refs/stash')).length) return [];
  const lines = splitOutput(await inRepo(gitFolder, ['log', '--walk-reflogs', '--format=%H%x09%P%x09%gs', 'refs/stash', '--']), '\n');
  return lines.map(line => {
    const [commit, parents, text] = line.split('\t');
    const branch = (text.match(/^(?:WIP on|On) (.+?): /) || [])[1];
    return { commit, baseCommit: parents.split(' ')[0], branch: branch === '(no branch)' ? null : branch };
  });
}

// Includes copies whose folder is gone. The first entry is the main folder of the repo.
async function readWorktrees(gitFolder) {
  const blocks = (await inRepo(gitFolder, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0').filter(Boolean);
  return blocks.slice(1).map(block => {
    const lines = splitOutput(block);
    const valueOf = name => (lines.find(line => line === name || line.startsWith(`${name} `)) || '').slice(name.length + 1);
    return {
      path: valueOf('worktree'),
      commit: valueOf('HEAD'),
      branch: valueOf('branch').replace('refs/heads/', '') || null,
      isLocked: lines.some(line => line === 'locked' || line.startsWith('locked '))
    };
  });
}

// Null for a new repo without a commit
async function readHeadCommit(gitFolder) {
  const output = await inRepo(gitFolder, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).catch(error => {
    if (error.code === 1) return '';
    throw error;
  });
  return output.trim() || null;
}

// All commits that were checked out in this repo or worktree, oldest first. Git still finds them here when no branch has them.
async function readHeadHistory(gitFolder) {
  const log = await fs.readFile(path.join(gitFolder, 'logs', 'HEAD'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  // Each line starts with the commit before and the commit after. Before the first one there are only zeros.
  return splitOutput(log, '\n').flatMap(line => line.split(' ', 2)).filter(commit => !/^0+$/.test(commit));
}

// The folder in the main clone that has the state of one copy
async function findGitFolderOfWorktree(commonFolder, copyPath) {
  const notes = path.join(commonFolder, 'worktrees');
  for (const name of await fs.readdir(notes)) {
    const pointer = (await fs.readFile(path.join(notes, name, 'gitdir'), 'utf8').catch(() => '')).trim();
    if (pointer && normalizePath(path.dirname(path.resolve(notes, name, pointer))) === normalizePath(copyPath)) return path.join(notes, name);
  }
  throw new Error('Git has no note about this copy');
}

// The commits that can be reached from `tips`, but not from `knownElsewhere`. Unknown commits in `knownElsewhere` are ignored.
async function findCommitsOnlyIn(gitFolder, tips, knownElsewhere) {
  if (!tips.length) return [];
  const input = [...tips, ...knownElsewhere.map(commit => `^${commit}`)].join('\n');
  return splitOutput(await inRepo(gitFolder, ['rev-list', '--ignore-missing', '--stdin'], { input: `${input}\n` }), '\n');
}

async function readUnfinishedWork(gitFolder) {
  const names = await fs.readdir(gitFolder);
  return names.filter(name => UNFINISHED_WORK[name]).map(name => UNFINISHED_WORK[name])[0] || null;
}

// The git folders of the submodules, also of those that are not checked out now
async function findModuleRepos(gitFolder) {
  const found = [];
  async function search(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const names = entries.map(entry => entry.name);
    if (names.includes('HEAD') && names.includes('objects')) {
      found.push(folder);
      return search(path.join(folder, 'modules'));
    }
    return Promise.all(entries.filter(entry => entry.isDirectory()).map(entry => search(path.join(folder, entry.name))));
  }
  await search(path.join(gitFolder, 'modules'));
  return found;
}

// ---------- one working folder ----------

// Throws when the folder is not a repo of its own, because git would silently answer for a repo further up
async function describeWorkingFolder(folder) {
  const output = await inFolder(folder, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir', 'HEAD^{commit}']);
  const [topFolder, gitFolder, commonFolder, commit] = splitOutput(output, '\n').map(line => line.trim());
  const [expected, real] = await Promise.all([folder, topFolder].map(value => fs.realpath(value)));
  if (expected.toLowerCase() !== real.toLowerCase()) throw new Error('This folder is not the top folder of a repo copy');
  return { gitFolder, commonFolder, commit, isWorktree: path.resolve(gitFolder) !== path.resolve(commonFolder) };
}

// Submodules are checked one by one, so here only a changed commit of a submodule counts
async function readStatus(folder) {
  const args = ['status', '--porcelain=v2', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=dirty'];
  const entries = splitOutput(await inFolder(folder, args));
  const withMark = mark => entries.filter(entry => entry.startsWith(`${mark} `)).map(entry => entry.slice(2));
  const changed = entries.filter(entry => /^[12u] /.test(entry)).map(entry => {
    // The path is the last field: "1 XY sub mH mI mW hH hI path", and a conflict ("u") has two more
    const fieldsBeforePath = entry.startsWith('u ') ? 10 : 8;
    return { path: entry.split(' ').slice(fieldsBeforePath).join(' '), line: entry };
  });
  return { changed, untracked: withMark('?'), ignored: withMark('!') };
}

// What git has in this copy: submodules, the content of all files, and files whose changes git was told to ignore
async function readTrackedFiles(folder) {
  const entries = splitOutput(await inFolder(folder, ['ls-files', '-v', '--stage', '-z'])).map(entry => {
    const [, tag, mode, hash, filePath] = entry.match(/^(\S) (\d+) ([0-9a-f]+) \d\t([\s\S]+)$/);
    return { tag, mode, hash, path: filePath };
  });
  return {
    submodulePaths: entries.filter(entry => entry.mode === '160000').map(entry => entry.path),
    linkPaths: entries.filter(entry => entry.mode === '120000').map(entry => entry.path),
    hashes: new Set(entries.map(entry => entry.hash)),
    // "S" is skip-worktree and a small letter is assume-unchanged
    hiddenFromStatus: entries.filter(entry => entry.tag === 'S' || /[a-z]/.test(entry.tag)).map(entry => ({ path: entry.path, hash: entry.hash }))
  };
}

// The ids that git gives to this content: with its usual line endings, and exactly as it is. Git has some files in the second form.
async function hashFiles(folder, paths) {
  if (!paths.length) return [];
  const hashWith = async (...options) => splitOutput(await inFolder(folder, ['hash-object', ...options, '--stdin-paths'], { input: `${paths.join('\n')}\n` }), '\n');
  const [usual, exact] = await Promise.all([hashWith(), hashWith('--no-filters')]);
  return paths.map((name, index) => [usual[index], exact[index]]);
}

// ---------- removing ----------

function removeWorktree(commonFolder, folder, { isForced = false } = {}) {
  return changeRepo(commonFolder, ['worktree', 'remove', ...(isForced ? ['--force'] : []), folder], { timeout: REMOVE_TIMEOUT_MS });
}

const deleteBranch = (commonFolder, branch) => changeRepo(commonFolder, ['branch', '-D', '--', branch]);

module.exports = {
  readRemoteUrl, readRefs, readCurrentBranch, readHeadCommit, readHeadHistory, findGitFolderOfWorktree, readStashes, readWorktrees, findCommitsOnlyIn, readUnfinishedWork, findModuleRepos,
  describeWorkingFolder, readStatus, readTrackedFiles, hashFiles, removeWorktree, deleteBranch
};
