// Loads the PRs of colleagues that the user reviews, with their threads and linked work items, and keeps the
// answer for a short time. Only reads from DevOps.
const { createDevopsClient } = require('./devopsClient');
const { readWorkspaceConfig } = require('./workspaceFiles');

const FRESH_FOR_MS = 50 * 1000;

async function loadReviewSources(cockpitDir, workspaceId) {
  const config = await readWorkspaceConfig(cockpitDir, workspaceId);
  const devops = createDevopsClient(config.devops);
  const userId = await devops.getMyUserId();
  const pullRequests = (await devops.getPullRequestsToReview(userId)).filter(pullRequest => pullRequest.createdBy.id !== userId);
  const detailed = await Promise.all(pullRequests.map(async pullRequest => {
    const { id: repositoryId } = pullRequest.repository;
    const [threads, workItemIds] = await Promise.all([
      devops.getThreads(repositoryId, pullRequest.pullRequestId),
      // Only a help for the grouping, so the page works without it
      devops.getPullRequestWorkItemIds(repositoryId, pullRequest.pullRequestId).catch(() => [])
    ]);
    return { ...pullRequest, threads, workItemIds };
  }));
  const workItemIds = [...new Set(detailed.flatMap(pullRequest => pullRequest.workItemIds))];
  const workItems = workItemIds.length ? await devops.getWorkItemFields(workItemIds, ['System.Title']).catch(() => []) : [];
  return {
    config,
    userId,
    pullRequests: detailed,
    workItemTitles: Object.fromEntries(workItems.map(item => [item.id, item.fields['System.Title']])),
    loadedAt: new Date().toISOString()
  };
}

// `load(workspaceId)` returns the sources. Requests during a load wait for that one load.
function createReviewSource({ load }) {
  const lastLoads = new Map();
  const runningLoads = new Map();

  function refresh(workspaceId) {
    const running = load(workspaceId).then(sources => {
      const entry = { sources, loadedAt: Date.now(), problem: null };
      lastLoads.set(workspaceId, entry);
      return entry;
    }, error => {
      // After a failed load the older answer is shown, and the page says why
      const last = lastLoads.get(workspaceId);
      if (!last) throw error;
      return { ...last, problem: error.message };
    }).finally(() => runningLoads.delete(workspaceId));
    runningLoads.set(workspaceId, running);
    return running;
  }

  return {
    get(workspaceId, skipCache = false) {
      const last = lastLoads.get(workspaceId);
      if (!skipCache && last && Date.now() - last.loadedAt < FRESH_FOR_MS) return Promise.resolve(last);
      return runningLoads.get(workspaceId) || refresh(workspaceId);
    }
  };
}

module.exports = { loadReviewSources, createReviewSource };
