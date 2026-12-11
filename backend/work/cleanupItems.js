// Finds what belongs to a task: repo copies, local branches and folders of its flow. Decides nothing about safety,
// but never returns a folder that must not be deleted.
const path = require('path');
const git = require('./cleanupGit');
const { exists, findPlaceProblem, isSamePath } = require('./cleanupFolders');
const { containsNumber, findTaskNumbers, repoNameByRemoteUrl } = require('./taskModel');
const { idsOf, isTaskKey, sharesNumber, subtasksOf } = require('./taskKeys');
const { normalizePath } = require('./folderPaths');

const REPOS_AT_ONCE = 8;
const NEVER_A_TASK_BRANCH = ['main', 'master', 'dev', 'develop'];

const withForwardSlashes = value => value.replace(/\\/g, '/');

async function mapInParallel(items, limit, work) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

// ---------- what belongs to the task ----------

function branchesNamedByHand(taskSettings, isWantedKey) {
  return Object.entries(taskSettings).filter(([key]) => isTaskKey(key) && isWantedKey(key))
    .flatMap(([, settings]) => subtasksOf(settings).flatMap(subtask => (Array.isArray(subtask.branches) ? subtask.branches : [])));
}

function createTaskCheck({ key, taskSettings, openIds, config }) {
  const ids = idsOf(key);
  const otherOpenIds = openIds.filter(id => !ids.includes(id));
  const namedByHand = branchesNamedByHand(taskSettings, other => sharesNumber(other, key));
  const namedForOthers = branchesNamedByHand(taskSettings, other => !sharesNumber(other, key));
  const neverOffered = [...NEVER_A_TASK_BRANCH, ...config.repos.map(repo => repo.target).filter(Boolean)];
  const isBranchOfTask = branch => Boolean(branch) && !neverOffered.includes(branch)
    && (namedByHand.includes(branch) || ids.some(id => containsNumber(branch, id)));

  return {
    isBranchOfTask,
    // The folder name may come from an older task, so it counts only when the branch names no task
    isCopyOfTask({ branch, path: copyPath }) {
      if (branch && (isBranchOfTask(branch) || findTaskNumbers(branch).length || namedForOthers.includes(branch))) return isBranchOfTask(branch);
      return ids.some(id => containsNumber(path.basename(copyPath), id));
    },
    describeOtherTasks(name) {
      const others = otherOpenIds.filter(id => containsNumber(name, id)).map(id => `#${id}`);
      if (namedForOthers.includes(name)) others.push('another task');
      return others.length ? [`It also belongs to ${others.join(', ')}`] : [];
    }
  };
}

// ---------- all repos on this PC ----------

// The main clones, and the repos of their submodules, because copies and branches are made from those too
async function findRepos(diskCopies, config) {
  const mainFolders = uniquePaths(diskCopies.map(copy => path.join(copy.isMainClone ? copy.path : copy.mainClonePath, '.git')));
  const topRepos = (await Promise.all(mainFolders.map(async folder => (await exists(path.join(folder, 'objects')) ? folder : null)))).filter(Boolean);
  const modules = (await Promise.all(topRepos.map(git.findModuleRepos))).flat();
  return mapInParallel(uniquePaths([...topRepos, ...modules]), REPOS_AT_ONCE, async commonFolder => {
    const [remoteUrl, worktrees, branches, mainBranch] = await Promise.all([
      git.readRemoteUrl(commonFolder), git.readWorktrees(commonFolder), git.readRefs(commonFolder, 'refs/heads'), git.readCurrentBranch(commonFolder)
    ]);
    const mainFolder = describeMainFolder(commonFolder);
    return { commonFolder, mainFolder, worktrees, branches, mainBranch, repo: repoNameByRemoteUrl(remoteUrl, config.repos) || path.basename(mainFolder) };
  });
}

const uniquePaths = paths => [...new Map(paths.map(value => [normalizePath(value), withForwardSlashes(value)])).values()];

// The repo of a submodule is in <main clone>/.git/modules/<path of the submodule>
function describeMainFolder(commonFolder) {
  const [clone, ...submodule] = withForwardSlashes(commonFolder).split(/\/\.git(?:\/modules\/|$)/);
  return [clone, ...submodule].filter(Boolean).join('/');
}

// ---------- items ----------

const isInAnotherCopy = (copy, copies) => copies.some(other => other !== copy && normalizePath(copy.path).startsWith(`${normalizePath(other.path)}/`));

// Copies that no main clone knows under this path. They are shown, so that it is clear why they cannot be deleted.
async function findUnknownCopies(registered, diskCopies, config) {
  const unknown = diskCopies.filter(copy => !copy.isMainClone && !registered.some(worktree => isSamePath(worktree.path, copy.path)));
  return Promise.all(unknown.map(async copy => ({
    path: copy.path, commit: '', branch: copy.branch, isLocked: false, isUnknown: true, commonFolder: '',
    repo: repoNameByRemoteUrl(copy.remoteUrl, config.repos) || copy.name,
    gitFolder: await git.describeWorkingFolder(copy.path).then(state => state.gitFolder, () => null)
  })));
}

// A folder that was moved without git still uses the state that git keeps under the old path
async function findMovedFolder(copy, unknownCopies) {
  const gitFolder = await git.findGitFolderOfWorktree(copy.commonFolder, copy.path);
  return (unknownCopies.find(other => other.gitFolder && isSamePath(other.gitFolder, gitFolder)) || { path: null }).path;
}

async function findCopies(repos, diskCopies, task, config) {
  const registered = repos.flatMap(repo => repo.worktrees.map(worktree => ({ ...worktree, repo: repo.repo, commonFolder: repo.commonFolder })));
  const unknown = await findUnknownCopies(registered, diskCopies, config);
  const all = [...registered, ...unknown];
  const ofTask = all.filter(copy => task.isCopyOfTask(copy) && !isInAnotherCopy(copy, all));
  const checked = await Promise.all(ofTask.map(async copy => {
    const isGone = !(await exists(copy.path));
    if (isGone) copy.movedTo = await findMovedFolder(copy, unknown);
    return { ...copy, kind: 'copy', isGone, placeProblem: await findPlaceProblem(copy.path, config, { isGone }) };
  }));
  return checked.filter(copy => !copy.placeProblem);
}

function findBranches(repos, task) {
  return repos.flatMap(({ repo, commonFolder, mainFolder, mainBranch, worktrees, branches }) => branches
    .map(ref => ({ name: ref.name.replace('refs/heads/', ''), commit: ref.commit }))
    .filter(branch => task.isBranchOfTask(branch.name))
    .map(branch => ({
      ...branch, kind: 'branch', repo, commonFolder, path: mainFolder, branch: branch.name,
      usedBy: [...(mainBranch === branch.name ? [mainFolder] : []), ...worktrees.filter(copy => copy.branch === branch.name).map(copy => copy.path)]
    })));
}

async function findFlowFolders(key, config) {
  const names = [...new Set([key, ...idsOf(key).map(String)])].map(name => `${name}-flow`);
  const folders = config.copyFolders.flatMap(copyFolder => names.map(name => withForwardSlashes(path.join(copyFolder, name))));
  const checked = await Promise.all(uniquePaths(folders).map(async folder => ({
    folder, isOffered: await exists(folder) && !await findPlaceProblem(folder, config) && !await exists(path.join(folder, '.git'))
  })));
  return checked.filter(({ isOffered }) => isOffered).map(({ folder }) => ({ kind: 'folder', repo: '', path: folder, branch: null }));
}

// `diskCopies` are the copies from copiesOnDisk.js
async function findItems({ key, config, diskCopies, taskSettings, openIds }) {
  const task = createTaskCheck({ key, taskSettings, openIds, config });
  const repos = await findRepos(diskCopies, config);
  const [copies, folders] = await Promise.all([findCopies(repos, diskCopies, task, config), findFlowFolders(key, config)]);
  return { copies, folders, branches: findBranches(repos, task), describeOtherTasks: task.describeOtherTasks };
}

module.exports = { findItems, mapInParallel };
