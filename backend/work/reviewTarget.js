// Where a decision from a PR review report should go: the open task of the PR and the Claude sessions of that task.
const { GROUP_NAMES, sharesNumber } = require('./taskKeys');
const { linkSessions } = require('./sessionLinks');
const { isInside } = require('./folderPaths');

const list = value => (Array.isArray(value) ? value : []);
const shortBranchName = name => name.replace('refs/heads/', '');

// The PR's own task first, because a report can name several tasks in one heading
function findTaskView(groups, pullRequestId, taskIds) {
  const views = GROUP_NAMES.flatMap(name => list(groups[name]));
  return views.find(view => list(view.pullRequests).some(({ id }) => id === pullRequestId))
    || views.find(view => taskIds.some(id => sharesNumber(view.key, String(id))))
    || null;
}

// A detached copy, made to read somebody's code, has no branch
const branchesOf = session => [...list(session.worktrees).map(({ branch }) => branch), ...list(session.createdBranches)]
  .filter(Boolean).map(shortBranchName);

function toSessionChoice({ session, linkedBecause }, branch, desktops) {
  const desktop = desktops.find(candidate => isInside(session.cwd, candidate.folder));
  return {
    id: session.id,
    title: session.title,
    cwd: session.cwd,
    desktopNumber: desktop ? desktop.number : null,
    isOpen: Boolean(session.isOpen),
    isWorking: Boolean(session.isWorking),
    lastActivityAt: session.lastActivityAt,
    // What the next prompt costs: without a warm cache, the whole conversation is sent again
    tokens: session.tokens || 0,
    cacheWarmUntil: session.cacheWarmUntil || null,
    worksOnBranch: Boolean(branch) && branchesOf(session).includes(branch),
    linkedBecause
  };
}

/**
 * `pages` is the tasks page, `sources` what it was built from, `taskSettings` the settings by task key.
 * Returns null when no open task has this PR or one of these task numbers. The sessions come best first:
 * the ones that made the PR's branch, then the newest.
 */
function findReviewTarget({ pages, sources, taskSettings, reportedLinks, desktops }, { pullRequestId, taskIds = [] }) {
  const view = findTaskView(pages.tasks.groups, pullRequestId, taskIds);
  if (!view) return null;
  const pullRequest = list(view.pullRequests).find(({ id }) => id === pullRequestId) || null;
  const links = linkSessions({
    tasks: [view], sessions: sources.sessionAnswer.sessions, taskSettings, reportedLinks, openIds: sources.openItems.map(({ id }) => id)
  }).get(view.key);
  const sessions = links.map(link => toSessionChoice(link, pullRequest && pullRequest.branch, list(desktops)));
  // A stable sort keeps "newest first" from linkSessions inside both groups
  sessions.sort((a, b) => Number(b.worksOnBranch) - Number(a.worksOnBranch));
  const desktop = view.desktop || view.suggestedDesktop;
  return {
    task: { key: view.key, title: view.title, desktop: desktop ? desktop.number : null },
    pullRequest: pullRequest && { id: pullRequest.id, repo: pullRequest.repo, branch: pullRequest.branch },
    sessions
  };
}

module.exports = { findReviewTarget };
