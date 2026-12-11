// What would be lost if a repo copy, a local branch or a folder was deleted. Only reads.
// A finding is something the user has to confirm. A blocker cannot be confirmed. A note is only information.
const fs = require('fs/promises');
const path = require('path');
const git = require('./cleanupGit');
const { isSamePath, scanFolder } = require('./cleanupFolders');
const { describeUsage } = require('./cleanupUsage');
const { isInside } = require('./folderPaths');

const MAX_NAMES = 3;
const MAX_FILES_TO_COMPARE = 1000;

// Ignored by git, and made again by a build, an installation or a test run
const OUTPUT_FOLDERS = new Set(['node_modules', 'bin', 'obj', 'build', 'dist', 'publish', 'generated', '.next', '.turbo', '.vs', 'coverage',
  'test-results', 'testresults', 'playwright-report', 'logs', 'run-logs']);
const OUTPUT_FILES = /(\.tsbuildinfo|\.log|^next-env\.d\.ts|^fodyweavers\.xsd)$/i;

const countOf = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function listNames(names) {
  const shown = names.slice(0, MAX_NAMES).join(', ');
  return names.length > MAX_NAMES ? `${shown} and ${names.length - MAX_NAMES} more` : shown;
}

// `detail` is not shown. It makes a later check notice that other files or commits are concerned now.
const finding = (text, detail = '') => ({ text, detail });
const fileFinding = (names, one, many, place, detail = names) => finding(`${countOf(names.length, one, many)}${place}: ${listNames(names)}`, detail);

// ---------- commits ----------

// Returns a function that says which commits reachable from `tips` are not on the server and not in a merged PR
function createCommitCheck({ server, mergedPullRequests }) {
  return async function checkCommits(gitFolder, tips, place = '') {
    const branches = await server.branchesOf(await git.readRemoteUrl(gitFolder));
    if (!branches) return [finding(`DevOps does not know the server of this repo${place}, so it is not known if its commits are saved there`, tips)];
    const known = [...branches.commits, ...mergedPullRequests.map(pullRequest => pullRequest.commit)];
    // The target branch only grows. Its last known commit is still on the server, even when the newest one was not fetched.
    if (branches.target) known.push(...(await git.readRefs(gitFolder, `refs/remotes/origin/${branches.target}`)).map(ref => ref.commit));
    const commits = await git.findCommitsOnlyIn(gitFolder, tips, known);
    return commits.length ? [finding(`${countOf(commits.length, 'commit', 'commits')} not found on the server${place}`, commits)] : [];
  };
}

function describeStashes(stashes, { branch, commit }) {
  const own = stashes.filter(stash => (stash.branch ? stash.branch === branch : stash.baseCommit === commit));
  return own.length ? [finding(`${countOf(own.length, 'stash', 'stashes')} made here. It stays in the main clone`, own.map(stash => stash.commit))] : [];
}

// ---------- files ----------

// A changed file can change again after the user confirmed its loss
async function describeFileVersions(folder, names) {
  return Promise.all(names.map(async name => {
    const stats = await fs.lstat(path.join(folder, name)).catch(() => null);
    return `${name} ${stats ? `${stats.size} ${stats.mtimeMs}` : 'missing'}`;
  }));
}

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
  return perEntry.flat().filter(name => !OUTPUT_FILES.test(path.posix.basename(name)));
}

// Builds also copy files that are in git, for example settings. Nothing is lost with such a copy.
async function findIgnoredFilesNotInGit(folder, ignored, knownHashes) {
  const names = await listIgnoredFiles(folder, ignored);
  if (names.length > MAX_FILES_TO_COMPARE) return names;
  const hashes = await git.hashFiles(folder, names);
  return names.filter((name, index) => !hashes[index].some(hash => knownHashes.has(hash)));
}

async function findHiddenChanges(folder, hiddenFromStatus) {
  const files = await Promise.all(hiddenFromStatus.map(async file =>
    fs.lstat(path.join(folder, file.path)).then(stats => (stats.isFile() ? file : null), () => null)));
  const existing = files.filter(Boolean);
  const hashes = await git.hashFiles(folder, existing.map(file => file.path));
  return existing.filter((file, index) => !hashes[index].includes(file.hash)).map(file => file.path);
}

async function checkFiles(folder, tracked, place) {
  const status = await git.readStatus(folder);
  const changed = status.changed.map(file => file.path);
  const [ignored, hidden] = await Promise.all([
    findIgnoredFilesNotInGit(folder, status.ignored, tracked.hashes),
    findHiddenChanges(folder, tracked.hiddenFromStatus)
  ]);
  const versionsOf = names => describeFileVersions(folder, names);
  const findings = [];
  if (changed.length) findings.push(fileFinding(changed, 'changed file', 'changed files', place, [status.changed.map(file => file.line), await versionsOf(changed)]));
  if (status.untracked.length) findings.push(fileFinding(status.untracked, 'file not in git', 'files not in git', place, await versionsOf(status.untracked)));
  if (ignored.length) findings.push(fileFinding(ignored, 'file that git ignores', 'files that git ignores', place, await versionsOf(ignored)));
  if (hidden.length) findings.push(fileFinding(hidden, 'changed file that git was told to skip', 'changed files that git was told to skip', place, await versionsOf(hidden)));
  if (tracked.linkPaths.length) findings.push(fileFinding(tracked.linkPaths, 'link that is in git', 'links that are in git', place));
  return findings;
}

// ---------- a repo copy with its submodules ----------

// Everything in a repo that disappears together with the copy: all its branches, tags and stashes
async function checkLostRepo(gitFolder, place, context) {
  const [refs, stashes, worktrees, headCommit] = await Promise.all([
    git.readRefs(gitFolder, 'refs/heads', 'refs/tags'),
    git.readStashes(gitFolder),
    git.readWorktrees(gitFolder),
    git.readHeadCommit(gitFolder)
  ]);
  const tips = [headCommit, ...refs.map(ref => ref.commit)].filter(Boolean);
  return {
    findings: [
      ...await context.checkCommits(gitFolder, [...new Set(tips)], place),
      ...(stashes.length ? [finding(`${countOf(stashes.length, 'stash', 'stashes')}${place}`, stashes.map(stash => stash.commit))] : [])
    ],
    blockers: worktrees.length ? [`Other repo copies were made from its submodule: ${listNames(worktrees.map(copy => copy.path))}`] : []
  };
}

// Returns what would be lost in this working folder, and in the submodules in it
async function checkWorkingFolder(folder, context, { name = '' } = {}) {
  const place = name ? ` in ${name}` : '';
  const { gitFolder, commonFolder, commit, isWorktree } = await git.describeWorkingFolder(folder);
  const tracked = await git.readTrackedFiles(folder);
  const submodules = await Promise.all(tracked.submodulePaths.map(async submodulePath => ({
    folder: path.join(folder, submodulePath), name: name ? `${name}/${submodulePath}` : submodulePath,
    hasGit: await fs.lstat(path.join(folder, submodulePath, '.git')).then(() => true, () => false)
  })));

  const [files, unfinished, commits, ...inner] = await Promise.all([
    checkFiles(folder, tracked, place),
    git.readUnfinishedWork(gitFolder),
    // A submodule with a repo of its own is checked as a whole in checkLostRepo
    isWorktree ? context.checkCommits(commonFolder, [commit], place) : [],
    ...submodules.map(submodule => (submodule.hasGit ? checkWorkingFolder(submodule.folder, context, submodule) : checkUnknownFiles(submodule)))
  ]);
  return {
    commit,
    commonFolder,
    // The repos that would be deleted with this copy
    lostRepos: [...(isWorktree ? [] : [{ gitFolder, name }]), ...inner.flatMap(result => result.lostRepos)],
    // Submodules can be linked to a repo that stays. Its note about them is removed after the copy.
    linkedSubmodules: [...(isWorktree && name ? [{ folder, commonFolder }] : []), ...inner.flatMap(result => result.linkedSubmodules)],
    repoFolders: [folder, ...inner.flatMap(result => result.repoFolders)],
    findings: [
      ...files,
      ...(unfinished ? [finding(`A ${unfinished} is not finished${place}`)] : []),
      ...commits,
      ...inner.flatMap(result => result.findings)
    ]
  };
}

// Git says nothing about files in the folder of a submodule that was not set up
async function checkUnknownFiles({ folder, name }) {
  const files = await scanFolder(folder).then(found => found.files, error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = files.map(file => path.relative(folder, file));
  return {
    lostRepos: [], linkedSubmodules: [], repoFolders: [],
    findings: names.length ? [fileFinding(names, 'file that git does not know', 'files that git does not know', ` in ${name}`, await describeFileVersions(folder, names))] : []
  };
}

const samePathIn = (folders, folder) => folders.some(candidate => isSamePath(candidate, folder));

async function checkLostRepos(gitFolder, checkedRepos, context) {
  const modules = await git.findModuleRepos(gitFolder);
  const known = checkedRepos.map(repo => repo.gitFolder);
  const notCheckedOut = modules.filter(folder => !samePathIn(known, folder))
    .map(folder => ({ gitFolder: folder, name: path.relative(path.join(gitFolder, 'modules'), folder).replace(/\\/g, '/') }));
  return Promise.all([...checkedRepos, ...notCheckedOut].map(repo => checkLostRepo(repo.gitFolder, ` in ${repo.name}`, context)));
}

function describeLinksFromOthers(folder, links) {
  const pointing = links.filter(link => isInside(link.target, folder) && !isInside(link.path, folder));
  return pointing.length ? [finding(`Other folders use files in it through a link: ${listNames(pointing.map(link => link.path))}`)] : [];
}

const textsOf = results => results.flatMap(result => result.blockers);

async function checkExistingCopy(copy, context) {
  if (copy.isUnknown) throw new Error('its main clone does not know it under this path');
  const state = await git.describeWorkingFolder(copy.path);
  if (!state.isWorktree) throw new Error('This is a main clone');
  if (!isSamePath(state.commonFolder, copy.commonFolder)) throw new Error('It belongs to another main clone than expected');
  const [checked, content, stashes] = await Promise.all([
    checkWorkingFolder(copy.path, context),
    scanFolder(copy.path),
    git.readStashes(copy.commonFolder)
  ]);
  const lost = await checkLostRepos(state.gitFolder, checked.lostRepos, context);
  const unknownRepos = content.repos.filter(folder => !samePathIn(checked.repoFolders, folder));
  return {
    commit: checked.commit,
    linkedSubmodules: checked.linkedSubmodules,
    blockers: [
      ...textsOf(lost),
      ...(unknownRepos.length ? [`There is another repo in it: ${listNames(unknownRepos)}. Move or delete that one first`] : [])
    ],
    findings: [
      ...checked.findings,
      ...lost.flatMap(result => result.findings),
      ...describeStashes(stashes, { branch: copy.branch, commit: checked.commit }),
      ...describeLinksFromOthers(copy.path, context.links)
    ]
  };
}

// Only git's note about the copy is left, with the repos of its submodules
async function checkGoneCopy(copy, context) {
  const gitFolder = await git.findGitFolderOfWorktree(copy.commonFolder, copy.path);
  const lost = await checkLostRepos(gitFolder, [], context);
  return {
    commit: copy.commit,
    linkedSubmodules: [],
    blockers: [...textsOf(lost), ...(copy.movedTo ? [`It was moved to ${copy.movedTo}, which still needs git's note about it`] : [])],
    findings: [
      finding('Its folder is gone. Only git\'s note about it is left. Do not delete it if you moved the folder'),
      ...await context.checkCommits(copy.commonFolder, [copy.commit]),
      ...lost.flatMap(result => result.findings)
    ]
  };
}

async function checkCopy(copy, context) {
  const usage = context.describeUsage(copy.path);
  const locked = copy.isLocked ? ['The copy is locked with "git worktree lock"'] : [];
  try {
    const result = await (copy.isGone ? checkGoneCopy : checkExistingCopy)(copy, context);
    return { ...result, blockers: [...usage.blockers, ...locked, ...result.blockers], findings: [...result.findings, ...usage.findings.map(text => finding(text))] };
  } catch (error) {
    return { commit: copy.commit || null, linkedSubmodules: [], findings: [], blockers: [...usage.blockers, ...locked, `Git cannot read this copy: ${error.message.split('\n')[0]}`] };
  }
}

// ---------- a local branch ----------

async function checkBranch(branch, context) {
  try {
    const [commits, stashes] = await Promise.all([
      context.checkCommits(branch.commonFolder, [branch.commit]),
      git.readStashes(branch.commonFolder)
    ]);
    return { commit: branch.commit, blockers: [], findings: [...commits, ...describeStashes(stashes, { branch: branch.name, commit: null })] };
  } catch (error) {
    return { commit: branch.commit, findings: [], blockers: [`Git cannot read this branch: ${error.message.split('\n')[0]}`] };
  }
}

// ---------- a folder of the flow ----------

async function checkFlowFolder(folder, context) {
  const usage = context.describeUsage(folder);
  try {
    const { files, repos } = await scanFolder(folder);
    const names = files.map(file => path.relative(folder, file));
    return {
      blockers: [...usage.blockers, ...(repos.length ? [`There is a repo in it: ${listNames(repos)}`] : [])],
      findings: [
        finding(`Plans and reviews of this task: ${countOf(names.length, 'file', 'files')}, not in git`, await describeFileVersions(folder, names)),
        ...describeLinksFromOthers(folder, context.links),
        ...usage.findings.map(text => finding(text))
      ]
    };
  } catch (error) {
    return { findings: [], blockers: [...usage.blockers, `The folder cannot be read (${error.code || error.message})`] };
  }
}

// ---------- what all checks share ----------

// `usage` is null when it is not known who uses the folders. Then nothing may be deleted.
function createCheckContext({ server, mergedPullRequests, usage, links }) {
  return {
    links,
    checkCommits: createCommitCheck({ server, mergedPullRequests }),
    describeUsage: folder => (usage.problem ? { blockers: [usage.problem], findings: [] } : describeUsage(folder, usage))
  };
}

module.exports = { createCheckContext, checkCopy, checkBranch, checkFlowFolder };
