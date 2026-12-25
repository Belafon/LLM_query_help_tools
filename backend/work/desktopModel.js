// Pure functions: they decide on which desktop a task belongs and build the answer for the desktop page.
const { containsNumber, repoNameById, repoNameByRemoteUrl } = require('./taskModel');
const { groupOfState, settingsOf, subtaskId, subtasksOf } = require('./taskKeys');
const { linkSessions } = require('./sessionLinks');
const { isInside } = require('./folderPaths');
const { UNREADABLE } = require('./copyStates');
const { describeStatuses } = require('./statusView');
const { splitVersionOf } = require('./taskSettings');

const MAX_SESSIONS = 8;
const NO_PULL_REQUEST_YET = { who: 'none', text: 'No PR yet' };
const EARLIER_PULL_REQUEST_FINISHED = { who: 'none', text: 'An earlier PR is finished, no new PR is open' };

const text = value => (typeof value === 'string' ? value.trim() : '');
const list = value => (Array.isArray(value) ? value : []);
const onlyOne = values => (new Set(values).size === 1 ? values[0] : null);
const shortBranchName = name => name.replace('refs/heads/', '');

function desktopOfPath(value, desktops) {
  return desktops.find(desktop => isInside(value, desktop.folder)) || null;
}

// ---------- branches and repo copies of a task ----------

function createBranchCheck(task, settings) {
  const namedByHand = subtasksOf(settings).flatMap(subtask => list(subtask.branches));
  return branch => Boolean(branch) && (namedByHand.includes(branch) || task.items.some(item => containsNumber(branch, item.id)));
}

function findCopiesOfTask(task, copies, settings) {
  const isBranchOfTask = createBranchCheck(task, settings);
  return copies.filter(copy => isBranchOfTask(copy.branch));
}

// Needs only the open work items, so git can work while the rest is still loading
function findCopiesOfActiveItems(openItems, copies, { stateGroups, taskSettings }) {
  const activeIds = openItems.filter(item => groupOfState(item.fields['System.State'], stateGroups) === 'active').map(item => item.id);
  const namedByHand = Object.values(taskSettings).flatMap(settings => subtasksOf(settings).flatMap(subtask => list(subtask.branches)));
  return copies.filter(({ branch }) => branch && (namedByHand.includes(branch) || activeIds.some(id => containsNumber(branch, id))));
}

function buildRepoRows(task, settings, { config: { repos }, branches, copies, copyStates, finishedPullRequests }) {
  const isBranchOfTask = createBranchCheck(task, settings);
  const rows = [];
  const rowOf = (repo, branch) => {
    const known = rows.find(row => row.repo === repo && row.branch === branch);
    if (known) return known;
    rows.push({ repo, branch, pullRequest: null, turn: null, copy: null });
    return rows[rows.length - 1];
  };

  for (const pullRequest of task.pullRequests) {
    Object.assign(rowOf(pullRequest.repo, pullRequest.branch), { pullRequest, turn: pullRequest.turn });
  }
  for (const branch of branches.filter(({ name }) => isBranchOfTask(shortBranchName(name)))) {
    rowOf(repoNameById(branch.repoId, repos), shortBranchName(branch.name));
  }
  for (const copy of findCopiesOfTask(task, copies, settings)) {
    const row = rowOf(repoNameByRemoteUrl(copy.remoteUrl, repos) || copy.name, copy.branch);
    const view = { path: copy.path, ...(copyStates.get(copy.path) || UNREADABLE) };
    // Two clones can use the same branch. Both can contain unsaved work, so both are shown.
    if (row.copy) rows.push({ ...row, copy: view });
    else row.copy = view;
  }

  const hadPullRequest = repo => finishedPullRequests.some(link => link.repo === repo && task.items.some(item => item.id === link.taskId));
  const repoNames = repos.map(repo => repo.name);
  const position = row => (repoNames.includes(row.repo) ? repoNames.indexOf(row.repo) : repoNames.length);
  return rows
    .map(row => ({ ...row, turn: row.turn || (hadPullRequest(row.repo) ? EARLIER_PULL_REQUEST_FINISHED : NO_PULL_REQUEST_YET) }))
    .sort((a, b) => position(a) - position(b));
}

// ---------- sessions ----------

function repoOfFolder(folder, copies, repos) {
  const copy = copies.filter(candidate => isInside(folder, candidate.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (!copy) return null;
  const submodule = copy.submodules.find(candidate => isInside(folder, `${copy.path}/${candidate.path}`));
  return repoNameByRemoteUrl((submodule || copy).remoteUrl, repos);
}

function reposOfSession(session, { config: { repos }, copies, branches }) {
  const fromFolders = session.workFolders.map(folder => repoOfFolder(folder, copies, repos));
  // The copies of older sessions are often deleted already, but their branches may still exist
  const createdBranches = [...session.worktrees.map(worktree => worktree.branch), ...session.createdBranches];
  const fromBranches = branches
    .filter(branch => createdBranches.includes(shortBranchName(branch.name)))
    .map(branch => repoNameById(branch.repoId, repos));
  const found = new Set([...fromFolders, ...fromBranches]);
  return repos.map(repo => repo.name).filter(name => found.has(name));
}

function toSessionView({ session, linkedBecause }, context) {
  const desktop = desktopOfPath(session.cwd, context.config.desktops);
  return {
    id: session.id,
    title: session.title,
    cwd: session.cwd,
    folder: (desktop ? desktop.folder : session.cwd).split(/[\\/]/).filter(Boolean).pop(),
    desktopNumber: desktop ? desktop.number : null,
    repos: reposOfSession(session, context),
    tokens: session.tokens,
    cache: {
      isWarm: Boolean(session.cacheWarmUntil) && Date.parse(session.cacheWarmUntil) > context.now,
      warmUntil: session.cacheWarmUntil
    },
    isOpen: session.isOpen,
    isWorking: session.isWorking,
    lastActivityAt: session.lastActivityAt,
    lastQuestion: session.lastQuestion,
    lastQuestionAt: session.lastQuestionAt,
    linkedBecause
  };
}

// ---------- which desktop ----------

function desktopByHand(settings, desktops) {
  const desktop = desktops.find(candidate => candidate.number === Number(settings.desktop));
  return desktop ? { number: desktop.number, reason: 'You put the task on this desktop by hand' } : null;
}

function desktopBySessions(links, desktops) {
  const numbers = links.map(({ session }) => desktopOfPath(session.cwd, desktops)).filter(Boolean).map(desktop => desktop.number);
  if (!numbers.length) return null;
  const whose = new Set(numbers).size > 1 ? 'Its newest Claude session runs' : numbers.length > 1 ? 'Its Claude sessions run' : 'Its Claude session runs';
  return { number: numbers[0], reason: `${whose} in this desktop's folder` };
}

function desktopByCopies(copies, desktops) {
  const desktop = copies.map(copy => desktopOfPath(copy.mainClonePath, desktops)).find(Boolean);
  return desktop ? { number: desktop.number, reason: 'Its repo copy was made from a repo in this desktop\'s folder' } : null;
}

function desktopByRelatedTask(task, priorities, desktopByActiveTaskId) {
  const rankings = priorities.tasks || {};
  const related = task.items.flatMap(item => list((rankings[item.id] || {}).related)).map(Number);
  const id = related.find(candidate => desktopByActiveTaskId.has(candidate));
  return id ? { number: desktopByActiveTaskId.get(id), reason: `The related task #${id} is active on this desktop` } : null;
}

function desktopWithFewestTasks(desktops, activeCounts) {
  const countOf = desktop => activeCounts.get(desktop.number) || 0;
  const emptiest = [...desktops].sort((a, b) => countOf(a) - countOf(b) || a.number - b.number)[0];
  if (!emptiest) return null;
  // The task itself has no tie to this desktop, so a list of many tasks should not show it
  return { number: emptiest.number, isOnlyFreest: true, reason: countOf(emptiest) ? 'This desktop has the fewest active tasks' : 'This desktop has no active task' };
}

function assignDesktops({ activeTasks, notStartedTasks, desktops, priorities, taskSettings, links, copies }) {
  const assigned = new Map();
  const activeCounts = new Map();
  const desktopByActiveTaskId = new Map();

  const findOwnDesktop = task => {
    const settings = settingsOf(taskSettings, task.key);
    return desktopByHand(settings, desktops)
      || desktopBySessions(links.get(task.key), desktops)
      || desktopByCopies(findCopiesOfTask(task, copies, settings), desktops);
  };
  const findDesktopNextToOthers = task => desktopByRelatedTask(task, priorities, desktopByActiveTaskId) || desktopWithFewestTasks(desktops, activeCounts);
  const assignActive = (task, desktop) => {
    assigned.set(task.key, desktop);
    if (!desktop) return;
    activeCounts.set(desktop.number, (activeCounts.get(desktop.number) || 0) + 1);
    task.items.forEach(item => desktopByActiveTaskId.set(item.id, desktop.number));
  };

  // Tasks with a desktop of their own go first, because the others are placed next to them
  const ownDesktops = new Map([...activeTasks, ...notStartedTasks].map(task => [task, findOwnDesktop(task)]));
  activeTasks.filter(task => ownDesktops.get(task)).forEach(task => assignActive(task, ownDesktops.get(task)));
  activeTasks.filter(task => !ownDesktops.get(task)).forEach(task => assignActive(task, findDesktopNextToOthers(task)));
  // Only a task of its own desktop must start there. The others may start on any desktop.
  notStartedTasks.forEach(task => {
    const own = ownDesktops.get(task);
    assigned.set(task.key, own ? { ...own, isOwn: true } : findDesktopNextToOthers(task));
  });
  return assigned;
}

/**
 * The next task of each desktop, as a map from the desktop's number to { task, reason }. A desktop suggests a task of
 * its own or one that no other desktop has. Priority comes first: a tie to the desktop only decides between tasks of
 * the same priority. The desktop with the fewest active tasks chooses first, and no task is suggested twice.
 */
function suggestNextTasks({ desktops, activeTasks, notStartedTasks, assigned }) {
  const countOf = desktop => activeTasks.filter(task => assigned.get(task.key).number === desktop.number).length;
  const order = [...desktops].sort((a, b) => countOf(a) - countOf(b) || a.number - b.number);
  const taken = new Set();
  const suggestions = new Map();
  for (const desktop of order) {
    const isHere = task => assigned.get(task.key).number === desktop.number;
    // Not-started tasks come sorted by priority and effort. One with a PR has started, only DevOps does not say so yet.
    const candidates = notStartedTasks.filter(task => !taken.has(task.key) && !task.pullRequests?.length
      && (!assigned.get(task.key).isOwn || isHere(task)));
    if (!candidates.length) continue;
    const mostImportant = candidates.filter(task => task.priority === candidates[0].priority);
    const isFree = task => assigned.get(task.key).isOnlyFreest;
    const task = mostImportant.find(isHere) || mostImportant.find(isFree) || mostImportant[0];
    taken.add(task.key);
    const reason = isHere(task) ? assigned.get(task.key).reason
      : `${task.priority ? `Priority ${task.priority}. ` : ''}No other task that waits and can start here is more important`;
    suggestions.set(desktop.number, { task, reason });
  }
  return suggestions;
}

// ---------- the whole answer ----------

function toDesktopTask(task, desktop, links, settings, statuses, context) {
  const rows = buildRepoRows(task, settings, context);
  const sessions = links.map(link => toSessionView(link, context));
  const taken = new Set();
  // Each row and session is shown once, so the first subtask that names it gets it
  const take = (candidates, isWanted) => {
    const found = candidates.filter(candidate => !taken.has(candidate) && isWanted(candidate));
    found.forEach(candidate => taken.add(candidate));
    return found;
  };

  const subtasks = subtasksOf(settings).map((subtask, index) => {
    const id = subtaskId(subtask, index);
    const repoRows = take(rows, row => list(subtask.branches).includes(row.branch));
    return {
      id,
      title: text(subtask.title),
      brief: text(subtask.brief),
      onlyRepo: onlyOne(repoRows.map(row => row.repo)),
      ...statuses.subtasks.get(id),
      // Also what is not shown, for example a branch that is not pushed yet
      savedBranches: list(subtask.branches),
      savedSessions: list(subtask.sessions),
      repoRows,
      sessions: take(sessions, session => list(subtask.sessions).includes(session.id))
    };
  });
  const otherSessions = sessions.filter(session => !taken.has(session));

  return {
    ...task,
    ...statuses.task,
    desktop,
    split: subtasks.length ? { reason: text(settings.split.reason), version: splitVersionOf(settings), subtasks } : null,
    notSplitReason: subtasks.length ? '' : text(settings.notSplitReason),
    repoRows: rows.filter(row => !taken.has(row)),
    sessions: otherSessions.slice(0, MAX_SESSIONS),
    ...(otherSessions.length > MAX_SESSIONS ? { olderSessionCount: otherSessions.length - MAX_SESSIONS } : {})
  };
}

function buildDesktopOverview({ config, groups, priorities, taskSettings, branches, copies, copyStates, sessions, finishedPullRequests, openIds, now,
  reportedLinks = {}, histories = new Map(), lastReports = new Map() }) {
  const desktops = list(config.desktops);
  const { active: activeTasks, notStarted: notStartedTasks } = groups;
  const context = { config: { ...config, desktops }, branches, copies, copyStates, finishedPullRequests, now };
  const links = linkSessions({ tasks: [...activeTasks, ...notStartedTasks], sessions, taskSettings, reportedLinks, openIds });
  const assigned = assignDesktops({ activeTasks, notStartedTasks, desktops, priorities, taskSettings, links, copies });
  const statuses = new Map(activeTasks.map(task => [task.key, describeStatuses({
    history: histories.get(task.key) || [],
    subtasks: subtasksOf(settingsOf(taskSettings, task.key)),
    sessions: links.get(task.key).map(link => link.session),
    lastReports
  })]));
  const isOn = (task, desktop) => assigned.get(task.key).number === desktop.number;
  const suggestions = suggestNextTasks({ desktops, activeTasks, notStartedTasks, assigned });

  return {
    assigned,
    statuses: new Map([...statuses].map(([key, { task }]) => [key, task])),
    desktops: desktops.map(desktop => {
      const { task: next, reason } = suggestions.get(desktop.number) || {};
      return {
        number: desktop.number,
        tasks: activeTasks
          .filter(task => isOn(task, desktop))
          .map(task => toDesktopTask(task, assigned.get(task.key), links.get(task.key), settingsOf(taskSettings, task.key), statuses.get(task.key), context)),
        suggestedNext: next ? { key: next.key, title: next.title, onlyRepo: next.onlyRepo, reason } : null
      };
    })
  };
}

module.exports = { buildDesktopOverview, findCopiesOfActiveItems };
