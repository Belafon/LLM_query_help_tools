// Pure functions: they compare the pull requests with what was seen at the last load and say in one sentence what happened.
const APPROVED_VOTE = 5;
const REJECTED_VOTE = -10;

const toIso = time => new Date(time).toISOString();

// Null when no finished build of the pull request is known
function findBuildState(pullRequestId, builds) {
  const newestByDefinition = new Map();
  for (const build of builds) {
    const isOfPullRequest = build.sourceBranch === `refs/pull/${pullRequestId}/merge` && build.result !== 'canceled';
    const known = newestByDefinition.get(build.definition.id);
    if (isOfPullRequest && (!known || build.finishTime > known.finishTime)) newestByDefinition.set(build.definition.id, build);
  }
  const newest = [...newestByDefinition.values()];
  if (!newest.length) return null;
  return { isBroken: newest.some(build => build.result === 'failed'), at: toIso(newest.map(build => build.finishTime).sort().pop()) };
}

function voters(pullRequest, isWanted, userId) {
  return (pullRequest.reviewers || []).filter(({ id, vote, isContainer }) => !isContainer && id !== userId && isWanted(vote));
}

function toSeen(pullRequest, before, { task, repo, builds, userId }) {
  const buildState = findBuildState(pullRequest.pullRequestId, builds);
  return {
    task, repo,
    isDraft: Boolean(pullRequest.isDraft),
    approvedBy: voters(pullRequest, vote => vote >= APPROVED_VOTE, userId).map(({ id }) => id),
    rejectedBy: voters(pullRequest, vote => vote === REJECTED_VOTE, userId).map(({ id }) => id),
    // Only the newest builds are loaded, so a pull request without one keeps what is known
    isBuildBroken: buildState ? buildState.isBroken : Boolean(before && before.isBuildBroken)
  };
}

function findChanges(pullRequest, before, seen, { builds, now }) {
  const name = `PR ${pullRequest.pullRequestId} in ${seen.repo}`;
  const firstNameOf = id => pullRequest.reviewers.find(reviewer => reviewer.id === id).displayName.trim().split(/\s+/)[0];
  const isNew = !before;
  const { isDraft, approvedBy, rejectedBy, isBuildBroken } = before || { isDraft: seen.isDraft, approvedBy: [], rejectedBy: [], isBuildBroken: false };
  const without = (ids, known) => ids.filter(id => !known.includes(id));

  const changes = [];
  if (isNew) changes.push({ at: toIso(pullRequest.creationDate), last: `${name} was opened${seen.isDraft ? ' as a draft' : ''}` });
  if (isDraft && !seen.isDraft) changes.push({ at: now, last: `${name} was published` });
  for (const id of without(seen.approvedBy, approvedBy)) changes.push({ at: now, last: `${firstNameOf(id)} approved ${name}` });
  for (const id of without(seen.rejectedBy, rejectedBy)) changes.push({ at: now, last: `${firstNameOf(id)} rejected ${name}` });
  if (isBuildBroken !== seen.isBuildBroken) {
    changes.push({ at: findBuildState(pullRequest.pullRequestId, builds).at, last: seen.isBuildBroken ? `The build of ${name} failed` : `The build of ${name} works again` });
  }
  return changes;
}

const FINISHED = { completed: 'merged', abandoned: 'abandoned' };

// `lastSeen` is null at the first run. Then nothing is reported, because everything would look new.
// `gonePullRequests` were open at the last load and are not any more.
function findDevopsEvents({ lastSeen, pullRequests, gonePullRequests, builds, taskKeyOf, repoNameOf, userId, now }) {
  const seenBefore = (lastSeen && lastSeen.pullRequests) || {};
  const nextSeen = {};
  const events = [];

  for (const pullRequest of pullRequests) {
    const id = pullRequest.pullRequestId;
    const before = seenBefore[id];
    const seen = toSeen(pullRequest, before, { task: taskKeyOf(pullRequest) || (before && before.task) || null, repo: repoNameOf(pullRequest), builds, userId });
    nextSeen[id] = seen;
    if (lastSeen && seen.task) events.push(...findChanges(pullRequest, before, seen, { builds, now }).map(change => ({ task: seen.task, ...change })));
  }

  const openIds = Object.keys(nextSeen);
  for (const id of Object.keys(seenBefore).filter(candidate => !openIds.includes(candidate))) {
    const pullRequest = gonePullRequests.find(candidate => candidate.pullRequestId === Number(id));
    const result = pullRequest && FINISHED[pullRequest.status];
    // Not known yet, so the next load looks again
    if (!result) nextSeen[id] = seenBefore[id];
    else if (seenBefore[id].task) {
      events.push({ task: seenBefore[id].task, at: toIso(pullRequest.closedDate || now), last: `PR ${id} in ${seenBefore[id].repo} was ${result}` });
    }
  }
  return { events, nextSeen: { pullRequests: nextSeen } };
}

module.exports = { findDevopsEvents };
