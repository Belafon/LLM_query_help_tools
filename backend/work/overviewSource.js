// Keeps what was loaded from DevOps, the disk and Claude. The pages are built from it for every request,
// so a change in the local files is visible at once and needs no new load.
const path = require('path');
const { buildWorkOverview } = require('./loadWorkOverview');
const { rememberLoad } = require('./afterLoad');

const FRESH_FOR_MS = 50 * 1000;

// `load` returns the sources of a workspace, see loadSources in loadWorkOverview.js
function createOverviewSource({ cockpitDir, load }) {
  const lastLoads = new Map();
  const runningLoads = new Map();

  async function keep(workspaceId, sources) {
    lastLoads.set(workspaceId, { sources, loadedAt: Date.now(), problem: null });
    const { tasks } = await buildWorkOverview(cockpitDir, workspaceId, sources);
    rememberLoad(path.join(cockpitDir, workspaceId), sources, tasks.groups);
  }

  function refresh(workspaceId) {
    const isNewest = () => runningLoads.get(workspaceId) === running;
    const running = load(workspaceId).then(async sources => {
      if (isNewest()) await keep(workspaceId, sources);
      return { sources, problem: null };
    }, error => {
      const last = lastLoads.get(workspaceId);
      if (!last) throw error;
      return isNewest() ? Object.assign(last, { problem: error.message }) : last;
    }).finally(() => {
      if (isNewest()) runningLoads.delete(workspaceId);
    });
    runningLoads.set(workspaceId, running);
    return running;
  }

  // Requests that come during a load wait for that one load
  async function getLoad(workspaceId, skipCache = false) {
    const last = lastLoads.get(workspaceId);
    if (!skipCache && last && Date.now() - last.loadedAt < FRESH_FOR_MS) return last;
    return runningLoads.get(workspaceId) || refresh(workspaceId);
  }

  return {
    getSources: async workspaceId => (await getLoad(workspaceId)).sources,

    async getPages(workspaceId, skipCache) {
      const { sources, problem } = await getLoad(workspaceId, skipCache);
      const pages = await buildWorkOverview(cockpitDir, workspaceId, sources);
      // After a failed load the older answer is shown, and the page says why
      return problem ? { tasks: { ...pages.tasks, problem }, desktops: { ...pages.desktops, problem } } : pages;
    },

    // After a change in DevOps. The next request loads again, and a load that started before the change does not count.
    forget(workspaceId) {
      runningLoads.delete(workspaceId);
      if (lastLoads.has(workspaceId)) lastLoads.get(workspaceId).loadedAt = 0;
    }
  };
}

module.exports = { createOverviewSource };
