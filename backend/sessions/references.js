// What a reference of a folder points to: a DevOps task, a PR, a branch, a folder or file on disk, or a link.
// The page has one field for all of them, so the kind is recognised from the text when it is not given.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { InputError } = require('../work/taskSettings');

const KINDS = ['task', 'pullRequest', 'branch', 'folder', 'file', 'url'];
const MAX_VALUE_LENGTH = 500;
const MAX_LABEL_LENGTH = 200;

const TASK = /^#?(\d{1,7})$/;
const PULL_REQUEST = /^(?:PR\s*#?|!)(\d{1,7})$/i;
const PULL_REQUEST_LINK = /\/_git\/([^/?#]+)\/pullrequest\/(\d{1,7})(?:[/?#]|$)/i;
const LINK = /^https?:\/\//i;

// Git Bash writes /c/Users for C:\Users, and ~ is the home folder on both systems
function toLocalPath(value) {
  if (process.platform === 'win32' && /^\/[A-Za-z](?:\/|$)/.test(value)) return `${value[1]}:${value.slice(2) || '/'}`;
  if (value === '~' || /^~[\\/]/.test(value)) return path.join(os.homedir(), value.slice(1));
  return value;
}

const looksLikePath = value => path.isAbsolute(toLocalPath(value));

// A name that git accepts for a branch, simplified
const isBranchName = value => /^[^\s~^:?*[\\]+$/.test(value) && !value.startsWith('-') && !value.includes('..') && !value.endsWith('/') && !value.endsWith('.lock');

// The repository name in a PR link, as the workspace calls it when it knows the repository
function repoOfLink(repositoryName, repos) {
  const known = repos.find(repo => [repo.repository, repo.name].some(name => typeof name === 'string' && name.toLowerCase() === repositoryName.toLowerCase()));
  return known ? known.name : repositoryName;
}

function readTask(value) {
  const match = value.match(TASK);
  if (!match) throw new InputError('A task is a number, for example 4351.');
  return { kind: 'task', value: String(Number(match[1])), repo: null };
}

function readPullRequest(value, repos) {
  const link = value.match(PULL_REQUEST_LINK);
  if (link) return { kind: 'pullRequest', value: String(Number(link[2])), repo: repoOfLink(decodeURIComponent(link[1]), repos) };
  const match = value.match(PULL_REQUEST) || value.match(TASK);
  if (!match) throw new InputError('A PR is a number such as 2960, "PR 2960", "!2960" or a link to it.');
  return { kind: 'pullRequest', value: String(Number(match[1])), repo: null };
}

function readLink(value) {
  try {
    if (LINK.test(value)) return { kind: 'url', value: new URL(value).href, repo: null };
  } catch {
    // Not a valid address, which the message below says
  }
  throw new InputError('A link starts with http:// or https://.');
}

async function readPath(value, kind) {
  const filePath = path.resolve(toLocalPath(value));
  const stats = await fs.promises.stat(filePath).catch(() => null);
  if (!stats) throw new InputError(`${filePath} does not exist on this PC.`);
  const found = stats.isDirectory() ? 'folder' : 'file';
  if (kind && kind !== found) throw new InputError(`${filePath} is a ${found}, not a ${kind}.`);
  return { kind: found, value: filePath, repo: null };
}

function readBranch(value) {
  const branch = value.replace(/^refs\/heads\//, '');
  if (!isBranchName(branch)) throw new InputError('This is not a task number, PR, link, existing folder or file, or a branch name.');
  return { kind: 'branch', value: branch, repo: null };
}

// Returns { kind, value, repo }. Without `kind`: digits or #4351 are a task, a PR link or !2960 / PR 2960 a PR,
// an absolute path a folder or file (it must exist), http(s) a link, and anything else a branch name.
// `repos` are the repos of the workspaces, to name the repo of a PR link.
async function recognizeReference(rawValue, kind, repos = []) {
  if (kind !== undefined && kind !== null && !KINDS.includes(kind)) throw new InputError(`The kind must be one of ${KINDS.join(', ')}.`);
  const value = typeof rawValue === 'string' ? rawValue.trim().replace(/^(["'])(.*)\1$/, '$2').trim() : '';
  if (!value) throw new InputError('Type a task number, a PR, a branch, a folder or file path, or a link.');
  if (value.length > MAX_VALUE_LENGTH) throw new InputError(`A reference has at most ${MAX_VALUE_LENGTH} characters.`);
  if (kind === 'task') return readTask(value);
  if (kind === 'pullRequest') return readPullRequest(value, repos);
  if (kind === 'url') return readLink(value);
  if (kind === 'folder' || kind === 'file') return readPath(value, kind);
  if (kind === 'branch') return readBranch(value);
  if (TASK.test(value)) return readTask(value);
  if (PULL_REQUEST.test(value) || PULL_REQUEST_LINK.test(value)) return readPullRequest(value, repos);
  if (LINK.test(value)) return readLink(value);
  if (looksLikePath(value)) return readPath(value, null);
  return readBranch(value);
}

function checkLabel(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new InputError('The label must be a text.');
  const label = value.replace(/\s+/g, ' ').trim();
  if (label.length > MAX_LABEL_LENGTH) throw new InputError(`A label has at most ${MAX_LABEL_LENGTH} characters.`);
  return label || null;
}

// The same reference written another way: paths are compared without regard to case on Windows only
function sameReference(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'folder' || a.kind === 'file') {
    const [first, second] = [path.resolve(a.value), path.resolve(b.value)];
    return process.platform === 'win32' ? first.toLowerCase() === second.toLowerCase() : first === second;
  }
  if (a.kind === 'branch') return a.value === b.value && (a.repo || null) === (b.repo || null);
  return a.value === b.value;
}

module.exports = { KINDS, recognizeReference, checkLabel, sameReference, toLocalPath, isBranchName };
