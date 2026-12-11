// Deletes the repo copies, local branches and flow folders of a finished task, after the user ticked them.
// Every item is checked again right before it is deleted, with fresh answers from git, DevOps, Claude and Windows.
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { createDevopsClient } = require('./devopsClient');
const { listEntries } = require('./copiesOnDisk');
const { readWorkspaceConfig, readTaskSettings } = require('./workspaceFiles');
const { containsNumber, linkedPullRequests, repoNameById } = require('./taskModel');
const { idsOf, isTaskKey } = require('./taskKeys');
const { isInside } = require('./folderPaths');
const { InputError } = require('./taskSettings');
const { findItems, mapInParallel } = require('./cleanupItems');
const { createCheckContext, checkCopy, checkBranch, checkFlowFolder } = require('./cleanupChecks');
const { findLinksBetweenCopies, scanFolder } = require('./cleanupFolders');
const { listSessions, listPrograms } = require('./cleanupUsage');
const { NotDeletedError, removeCopy, removeFolder, removeBranch } = require('./cleanupRemove');

const COPIES_AT_ONCE = 4;
const ORDER = { copy: 1, folder: 2, branch: 3 };
const LOG_FILE = 'cleanup-log.jsonl';

class CleanupError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

// ---------- DevOps ----------

async function readPullRequest(devops, id) {
  return devops.getPullRequest(id).catch(error => {
    throw new CleanupError(502, `PR ${id} cannot be read, so it is not known if the task is finished. ${error.message}`);
  });
}

// The pull requests of the task: the linked ones, and open ones whose branch has the task's number
async function loadTaskFromDevops({ devops, ids, config }) {
  const userId = await devops.getMyUserId();
  const [workItems, openPullRequests] = await Promise.all([devops.getWorkItemsWithRelations(ids), devops.getActivePullRequests(userId)]);
  const linkedIds = [...new Set(workItems.flatMap(linkedPullRequests).map(link => link.id))];
  const linked = await Promise.all(linkedIds.map(id => readPullRequest(devops, id)));
  const isOfTask = pullRequest => ids.some(id => containsNumber(pullRequest.sourceRefName, id));
  const pullRequests = [...linked, ...openPullRequests.filter(pullRequest => !linkedIds.includes(pullRequest.pullRequestId) && isOfTask(pullRequest))];
  return {
    pullRequests,
    openPullRequests,
    reason: findReasonNotToOffer({ ids, workItems, pullRequests, userId, finishedStates: config.devops.finishedStates })
  };
}

function findReasonNotToOffer({ ids, workItems, pullRequests, userId, finishedStates }) {
  if (ids.some(id => !workItems.some(item => item.id === id))) return 'DevOps does not know this task';
  if (workItems.some(item => (item.fields['System.AssignedTo'] || {}).id !== userId)) return 'This task is not assigned to you';
  const open = pullRequests.find(pullRequest => !['completed', 'abandoned'].includes(pullRequest.status));
  if (open) return `PR ${open.pullRequestId} is still open`;
  const isFinished = workItems.every(item => finishedStates.includes(item.fields['System.State']));
  return isFinished || pullRequests.length ? '' : 'The task is not finished and has no finished PR';
}

// Asks DevOps, because what git remembers about the server can be old: a branch may be deleted there
function createServer(devops, config) {
  const answers = new Map();
  const urlOf = repo => `${config.devops.url}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repository)}`.toLowerCase();
  const withoutUser = url => url.replace(/^(\w+:\/\/)[^/@]+@/, '$1').replace(/\/+$/, '').toLowerCase();
  const load = async repo => {
    const branches = await devops.getBranches(repo.id);
    return { commits: branches.map(ref => ref.objectId), target: branches.some(ref => ref.name === `refs/heads/${repo.target}`) ? repo.target : null };
  };
  return {
    // Null when this is not one of the repos in workspace.json
    branchesOf(remoteUrl) {
      const repo = config.repos.find(candidate => urlOf(candidate) === withoutUser(remoteUrl));
      if (!repo) return null;
      if (!answers.has(repo.id)) answers.set(repo.id, load(repo));
      return answers.get(repo.id);
    }
  };
}

// ---------- who uses the folders ----------

async function loadUsage({ findSessions, findPrograms }, sources) {
  const [sessions, programs] = await Promise.all([findSessions().catch(() => null), findPrograms().catch(() => null)]);
  if (!sessions) return { problem: 'Claude did not say which sessions are open' };
  if (!programs) return { problem: 'Windows did not say which programs are running' };
  const openIds = sessions.filter(session => session.isOpen).map(session => session.id);
  return { sessions, programs, openSessions: sources.sessionAnswer.sessions.filter(session => openIds.includes(session.id)) };
}

// ---------- the list ----------

const identityOf = item => hash([item.kind, item.path, item.commonFolder || '', item.branch || '']);
const identityInId = id => id.split('.')[0];

// The second part changes when something else would be lost than before, so an old confirmation does not count for it
function toView(item, { findings = [], blockers = [], notes = [] }) {
  return {
    id: `${identityOf(item)}.${hash(findings)}`,
    kind: item.kind,
    repo: item.repo,
    path: item.path,
    branch: item.branch || '',
    sizeBytes: null,
    isTicked: !blockers.length && !findings.length,
    isBlocked: blockers.length > 0,
    findings: [...blockers, ...findings.map(finding => finding.text)],
    notes
  };
}

function describePullRequests(item, commit, { pullRequests, repos }) {
  const isSameRepo = pullRequest => (repoNameById(pullRequest.repository.id, repos) || pullRequest.repository.name) === item.repo;
  return pullRequests
    .filter(pullRequest => isSameRepo(pullRequest) && (pullRequest.sourceRefName === `refs/heads/${item.branch}` || commitOf(pullRequest) === commit))
    .map(pullRequest => `PR ${pullRequest.pullRequestId} is ${pullRequest.status === 'completed' ? 'merged' : pullRequest.status}`);
}

const commitOf = pullRequest => (pullRequest.lastMergeSourceCommit || {}).commitId || null;

function findOpenPullRequestBlockers(item, { openPullRequests, repos }) {
  return openPullRequests
    .filter(pullRequest => item.branch && pullRequest.sourceRefName === `refs/heads/${item.branch}` && (repoNameById(pullRequest.repository.id, repos) || item.repo) === item.repo)
    .map(pullRequest => `PR ${pullRequest.pullRequestId} of this branch is still open`);
}

// The functions that find users of a folder are replaced in tests. `remove` can be replaced, so that nothing can be deleted.
function createCleanup({ cockpitDir, getSources, createDevops = createDevopsClient, findSessions = listSessions, findPrograms = listPrograms,
  remove = { copy: removeCopy, folder: removeFolder, branch: removeBranch } }) {
  let isRunning = false;

  async function loadTask(workspaceId, key) {
    if (!isTaskKey(key)) throw new CleanupError(404, 'This task does not exist');
    const config = await readWorkspaceConfig(cockpitDir, workspaceId);
    const devops = createDevops(config.devops);
    return { workspaceId, key, config, devops, ...await loadTaskFromDevops({ devops, ids: idsOf(key), config }) };
  }

  async function findItemsOfTask({ workspaceId, key, config }, sources) {
    const [{ copies }, { taskSettings }] = await Promise.all([
      listEntries(config.copyFolders, config.desktops.map(desktop => desktop.folder)), readTaskSettings(cockpitDir, workspaceId)
    ]);
    return findItems({ key, config, diskCopies: copies, taskSettings, openIds: sources.openItems.map(item => item.id) });
  }

  // Checks all items, or only the one with the given identity
  async function checkItems(task, onlyIdentity = null) {
    const { config, devops, pullRequests, openPullRequests } = task;
    const sources = await getSources(task.workspaceId);
    const [items, usage, links] = await Promise.all([
      findItemsOfTask(task, sources), loadUsage({ findSessions, findPrograms }, sources), findLinksBetweenCopies(config.copyFolders)
    ]);
    const mergedPullRequests = pullRequests.filter(pullRequest => pullRequest.status === 'completed' && commitOf(pullRequest))
      .map(pullRequest => ({ commit: commitOf(pullRequest) }));
    const context = createCheckContext({ server: createServer(devops, config), mergedPullRequests, usage, links });
    const pullRequestContext = { pullRequests, openPullRequests, repos: config.repos };
    const isWanted = item => !onlyIdentity || identityOf(item) === onlyIdentity;

    const check = async (item, runCheck) => {
      const result = await runCheck(item, context);
      const otherTasks = items.describeOtherTasks(item.branch || path.basename(item.path));
      return {
        item, ...result,
        findings: [...result.findings, ...otherTasks.map(text => ({ text, detail: '' }))],
        blockers: [...findOpenPullRequestBlockers(item, pullRequestContext), ...result.blockers],
        notes: describePullRequests(item, result.commit, pullRequestContext)
      };
    };
    return {
      items,
      copies: await mapInParallel(items.copies.filter(isWanted), COPIES_AT_ONCE, copy => check(copy, checkCopy)),
      folders: await mapInParallel(items.folders.filter(isWanted), COPIES_AT_ONCE, folder => check(folder, ({ path: folderPath }) => checkFlowFolder(folderPath, context))),
      branches: await mapInParallel(items.branches.filter(isWanted), COPIES_AT_ONCE, branch => check(branch, checkBranch))
    };
  }

  // Git keeps a branch as long as a copy uses it, so such a branch can only be deleted after its copy.
  // The copy can also use it in a submodule.
  function toBranchView(result, copies, copyViews) {
    const copyThatUses = folder => copies.findIndex(({ item }) => isInside(folder, item.path));
    const isOwnCopy = folder => copyThatUses(folder) !== -1 && !copyViews[copyThatUses(folder)].isBlocked;
    const others = result.item.usedBy.filter(folder => !isOwnCopy(folder));
    const ownCopies = [...new Set(result.item.usedBy.filter(isOwnCopy).map(folder => copyViews[copyThatUses(folder)]))];
    const view = toView(result.item, { ...result, blockers: [...result.blockers, ...others.map(folder => `It is checked out in ${folder}`)] });
    return { ...view, isTicked: view.isTicked && ownCopies.every(copy => copy.isTicked), onlyAfter: view.isBlocked ? [] : ownCopies.map(copy => copy.id) };
  }

  async function list(workspaceId, key) {
    const task = await loadTask(workspaceId, key);
    if (task.reason) return { isOffered: false, reason: task.reason, items: [] };
    const { copies, folders, branches } = await checkItems(task);
    const copyViews = copies.map(result => toView(result.item, result));
    return {
      isOffered: true,
      reason: '',
      items: [...copyViews, ...folders.map(result => toView(result.item, result)), ...branches.map(result => toBranchView(result, copies, copyViews))]
    };
  }

  async function measure(workspaceId, key, id) {
    const config = await readWorkspaceConfig(cockpitDir, workspaceId);
    if (!isTaskKey(key) || typeof id !== 'string') throw new CleanupError(404, 'This task or item does not exist');
    const { copies, folders } = await findItemsOfTask({ workspaceId, key, config }, await getSources(workspaceId));
    const item = [...copies, ...folders].find(candidate => identityOf(candidate) === identityInId(id));
    if (!item) throw new CleanupError(404, 'This item does not exist any more');
    return { id, sizeBytes: item.isGone ? 0 : (await scanFolder(item.path, { isMeasured: true })).sizeBytes };
  }

  // ---------- deleting ----------

  function findReasonToSkip(result, id, confirmedIds) {
    if (result.blockers.length) return result.blockers.join('. ');
    if (result.item.usedBy && result.item.usedBy.length) return `It is checked out in ${result.item.usedBy.join(', ')}`;
    if (!result.findings.length) return null;
    const texts = result.findings.map(finding => finding.text).join('. ');
    if (!confirmedIds.includes(id)) return `Not confirmed: ${texts}`;
    const currentId = toView(result.item, result).id;
    return currentId === id ? null : `It changed after you opened the list, so look at it again: ${texts}`;
  }

  async function removeItem(task, result, isLossConfirmed) {
    const { item } = result;
    if (item.kind === 'copy') {
      await remove.copy(item, { config: task.config, isLossConfirmed, contents: result.contents, linkedSubmodules: result.linkedSubmodules });
    } else if (item.kind === 'folder') await remove.folder(item.path, task.config);
    else await remove.branch(item);
  }

  async function checkAndRemove(workspaceId, key, id, confirmedIds) {
    let result = null;
    const answer = (outcome, reason = '') => ({ outcome, reason, result });
    try {
      const task = await loadTask(workspaceId, key);
      if (task.reason) return answer('skipped', task.reason);
      const checked = await checkItems(task, identityInId(id));
      result = [...checked.copies, ...checked.folders, ...checked.branches][0] || null;
      if (!result) return answer('skipped', 'It is not among the items of this task any more');
      const reason = findReasonToSkip(result, id, confirmedIds);
      if (reason) return answer('skipped', reason);
      await removeItem(task, result, result.findings.length > 0);
      return answer('deleted');
    } catch (error) {
      return answer(error instanceof NotDeletedError ? 'skipped' : 'failed', error.message);
    }
  }

  // Copies first, because a branch can only be deleted when no copy uses it
  async function sortIds(workspaceId, key, ids) {
    const config = await readWorkspaceConfig(cockpitDir, workspaceId);
    const { copies, folders, branches } = await findItemsOfTask({ workspaceId, key, config }, await getSources(workspaceId));
    const kinds = new Map([...copies, ...folders, ...branches].map(item => [identityOf(item), item.kind]));
    const positionOf = id => ORDER[kinds.get(identityInId(id))] || 0;
    return [...new Set(ids)].sort((a, b) => positionOf(a) - positionOf(b));
  }

  async function removeAll(workspaceId, key, ids, confirmedIds) {
    const logFile = path.join(cockpitDir, workspaceId, LOG_FILE);
    // Without the log, a deleted branch could not be restored. So nothing is deleted when it cannot be written.
    fs.appendFileSync(logFile, '');
    const items = [];
    for (const id of await sortIds(workspaceId, key, ids)) {
      const { outcome, reason, result } = await checkAndRemove(workspaceId, key, id, confirmedIds);
      const { kind = '', repo = '', path: itemPath = '', branch = '', commonFolder = '' } = result ? result.item : {};
      const view = { id, kind, repo, path: itemPath, branch: branch || '', result: outcome, reason };
      items.push(view);
      fs.appendFileSync(logFile, `${JSON.stringify({
        at: new Date().toISOString(), task: key, ...view, commit: (result && result.commit) || '', gitFolder: commonFolder || '',
        lost: result && outcome !== 'skipped' ? result.findings.map(finding => finding.text) : []
      })}\n`);
    }
    return { items };
  }

  async function removeItems(workspaceId, key, { ids, confirmLoss = [] }) {
    const isListOfIds = value => Array.isArray(value) && value.every(id => typeof id === 'string' && /^[0-9a-f]{16}\.[0-9a-f]{16}$/.test(id));
    if (!isListOfIds(ids) || !ids.length || !isListOfIds(confirmLoss)) throw new InputError('Choose what to delete');
    if (!isTaskKey(key)) throw new CleanupError(404, 'This task does not exist');
    if (isRunning) throw new CleanupError(409, 'Another clean-up is still running');
    isRunning = true;
    try {
      return await removeAll(workspaceId, key, ids, confirmLoss);
    } finally {
      isRunning = false;
    }
  }

  return { list, measure, removeItems };
}

module.exports = { createCleanup, CleanupError };
