// Asks git what would be lost if a repo copy was deleted. Only reads: no fetch, and no lock that could disturb other work.
const path = require('path');
const { execFile } = require('child_process');
const { readBranchOfCopy } = require('./copiesOnDisk');

const GIT_TIMEOUT_MS = 10000;
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const UNREADABLE = { state: 'Git cannot read this copy', isClean: false };

function runGit(folder, args) {
  const options = {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: MAX_OUTPUT_BYTES
  };
  return new Promise((resolve, reject) => {
    // Without this setting, a status could start git's file watcher, which keeps running
    execFile('git', ['-C', folder, '-c', 'core.fsmonitor=false', ...args], options, (error, output) => (error ? reject(error) : resolve(output)));
  });
}

const countOf = (count, one, many) => (count ? `${count} ${count === 1 ? one : many}` : null);

function describeState({ changed, untracked, localCommits }) {
  const parts = [
    countOf(changed, 'changed file', 'changed files'),
    countOf(untracked, 'file not in git', 'files not in git'),
    countOf(localCommits, 'commit only on this PC', 'commits only on this PC')
  ].filter(Boolean);
  return { state: parts.join(', ') || 'Nothing unsaved', isClean: parts.length === 0 };
}

async function countLocalCommits(folder) {
  return Number(await runGit(folder, ['rev-list', '--count', 'HEAD', '--not', '--remotes']));
}

// Starting git is slow on Windows, so one command answers as much as possible
function parseStatus(output) {
  const lines = output.split('\0').filter(Boolean);
  const header = name => (lines.find(line => line.startsWith(`# branch.${name} `)) || '').slice(`# branch.${name} `.length);
  const files = lines.filter(line => !line.startsWith('# '));
  const untracked = files.filter(line => line.startsWith('? ')).length;
  return {
    changed: files.length - untracked,
    untracked,
    isPushed: header('upstream') === `origin/${header('head')}` && header('ab').startsWith('+0 ')
  };
}

// On a branch of its own, a submodule can have commits that are not on the server. Otherwise it shows the commit
// that the repo asks for, or the status lists it as changed.
async function findSubmodulesOnBranch(copy) {
  const folders = copy.submodules.map(submodule => path.join(copy.path, submodule.path));
  const isOnBranch = await Promise.all(folders.map(async folder => Boolean(await readBranchOfCopy(folder))));
  return folders.filter((folder, index) => isOnBranch[index]);
}

async function readCopyState(copy) {
  try {
    const [status, submodules] = await Promise.all([
      runGit(copy.path, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all']),
      findSubmodulesOnBranch(copy)
    ]);
    const { changed, untracked, isPushed } = parseStatus(status);
    const commitCounts = await Promise.all([...(isPushed ? [] : [copy.path]), ...submodules].map(countLocalCommits));
    return describeState({ changed, untracked, localCommits: commitCounts.reduce((sum, count) => sum + count, 0) });
  } catch {
    return UNREADABLE;
  }
}

async function readCopyStates(copies) {
  return new Map(await Promise.all(copies.map(async copy => [copy.path, await readCopyState(copy)])));
}

module.exports = { readCopyStates, parseStatus, describeState, UNREADABLE, runGit };
