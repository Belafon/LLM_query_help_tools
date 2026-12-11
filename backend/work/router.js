const express = require('express');
const path = require('path');
const { COCKPIT_DIR, listWorkspaces, findWorkspaceId, readWorkspaceConfig } = require('./workspaceFiles');
const { loadSources } = require('./loadWorkOverview');
const { createOverviewSource } = require('./overviewSource');
const { createRanker } = require('./ranking');
const { StateChangeError } = require('./devopsWriter');
const { InputError, ConflictError } = require('./taskSettings');
const { saveSetting, saveUserStatus, changeState } = require('./taskChanges');
const { toHistoryView } = require('./statusView');
const { createCleanup, CleanupError } = require('./cleanup');
const { subtasksOf } = require('./taskKeys');
const { openWorkspace, readTasks } = require('../taskStatus/workspaces');
const { readHistory } = require('../taskStatus/statusHistory');
const { ensureRunner } = require('./runnerStarter');
const { createSessionStart } = require('./sessionStart');
const { createDesktopWindows, WindowsBusyError } = require('./desktopWindows');

class NotFoundError extends Error {}

function describeError(error, otherStatus) {
  if (error instanceof StateChangeError) return [error.status, { error: error.message, changed: error.changed, notChanged: error.notChanged }];
  if (error instanceof CleanupError) return [error.status, { error: error.message }];
  if (error instanceof NotFoundError) return [404, { error: error.message }];
  if (error instanceof ConflictError || error instanceof WindowsBusyError) return [409, { error: error.message }];
  return [error instanceof InputError ? 400 : otherStatus, { error: error.message }];
}

// `broadcast` sends a message to all open pages. `load`, `loadQuery`, `startRunner`, `runnerUrl` and `desktopWindows` are replaced in tests, and so are the functions in `cleanupOptions`.
function createWorkRouter({ cockpitDir = COCKPIT_DIR, load = id => loadSources(cockpitDir, id), loadQuery, broadcast, startRunner = ensureRunner, runnerUrl = 'http://127.0.0.1:3457', desktopWindows = createDesktopWindows(), cleanupOptions = {} } = {}) {
  const router = express.Router();
  const overview = createOverviewSource({ cockpitDir, load });
  const ranker = createRanker({
    cockpitDir, loadQuery, broadcast,
    getSources: overview.getSources,
    getGroups: async workspaceId => (await overview.getPages(workspaceId)).tasks.groups
  });

  async function requireRunner() {
    if (!await startRunner()) throw new Error('The program that runs Claude did not start. The reason may be in user_data/cockpit/runner.log.');
  }
  const sessionStart = createSessionStart({ cockpitDir, overview, requireRunner, runnerUrl });

  const cleanup = createCleanup({ cockpitDir, getSources: overview.getSources, ...cleanupOptions });

  // Answers with what `handle` returns, or with one sentence about what went wrong
  const answer = (handle, errorStatus = 500) => async (req, res) => {
    try {
      res.json(await handle(req));
    } catch (error) {
      const [status, body] = describeError(error, errorStatus);
      if (status >= 500) console.error(`${req.method} ${req.path} failed:`, error.message);
      res.status(status).json(body);
    }
  };

  async function findWorkspace(req) {
    const workspaceId = await findWorkspaceId(cockpitDir, req.params.workspace);
    if (!workspaceId) throw new NotFoundError('This workspace does not exist');
    return workspaceId;
  }

  async function findTaskOfRequest(req) {
    const workspaceId = await findWorkspace(req);
    const workspace = openWorkspace(path.join(cockpitDir, workspaceId));
    const task = readTasks(workspace).get(req.params.key);
    if (!task) throw new NotFoundError('This task does not exist any more. It may have been joined with another one or split. Reload the page.');
    return { workspaceId, workspace, task };
  }

  const change = save => answer(async req => {
    await save(await findTaskOfRequest(req), req.body || {});
    return { ok: true };
  });

  router.get('/workspaces', answer(async () => ({ workspaces: await listWorkspaces(cockpitDir) })));

  // The chat of the page talks to the runner directly. This only makes sure that it runs.
  router.post('/runner/start', answer(async () => {
    await requireRunner();
    return { ok: true };
  }, 503));

  for (const page of ['tasks', 'desktops']) {
    router.get(`/:workspace/${page}`, answer(async req =>
      (await overview.getPages(await findWorkspace(req), req.query.refresh === '1'))[page], 502));
  }

  router.get('/:workspace/tasks/:key/status', answer(async req => {
    const { workspace, task } = await findTaskOfRequest(req);
    return { history: toHistoryView(readHistory(workspace, task.key), subtasksOf(task.settings)) };
  }));
  router.post('/:workspace/tasks/:key/status', change(saveUserStatus));
  router.patch('/:workspace/tasks/:key', change(saveSetting));
  router.post('/:workspace/tasks/:key/state', change(async (context, body) => {
    try {
      await changeState(context, body);
    } finally {
      overview.forget(context.workspaceId);
    }
  }));

  router.get('/:workspace/tasks/:key/start', answer(async req => sessionStart.describe(await findTaskOfRequest(req), req.query), 502));
  router.post('/:workspace/tasks/:key/sessions', answer(async req => sessionStart.start(await findTaskOfRequest(req), req.body || {}), 502));

  router.get('/:workspace/tasks/:key/cleanup', answer(async req => cleanup.list(await findWorkspace(req), req.params.key), 502));
  router.get('/:workspace/tasks/:key/cleanup/size', answer(async req => cleanup.measure(await findWorkspace(req), req.params.key, req.query.id)));
  router.post('/:workspace/tasks/:key/cleanup', answer(async req => {
    const workspaceId = await findWorkspace(req);
    try {
      return await cleanup.removeItems(workspaceId, req.params.key, req.body || {});
    } finally {
      overview.forget(workspaceId);
    }
  }));

  router.get('/:workspace/rank', answer(async req => ranker.stateOf(await findWorkspace(req))));
  router.post('/:workspace/rank', answer(async req => {
    const workspaceId = await findWorkspace(req);
    ranker.start(workspaceId);
    return ranker.stateOf(workspaceId);
  }));

  async function findDesktopsOfRequest(req) {
    const workspaceId = await findWorkspace(req);
    const { desktops } = await readWorkspaceConfig(cockpitDir, workspaceId);
    return { workspaceId, numbers: desktops.map(desktop => desktop.number) };
  }

  router.post('/:workspace/windows/open-all', answer(async req => {
    const { workspaceId, numbers } = await findDesktopsOfRequest(req);
    return desktopWindows.open(workspaceId, numbers);
  }));
  router.post('/:workspace/windows/:command(open|show)/:desktop', answer(async req => {
    const { workspaceId, numbers } = await findDesktopsOfRequest(req);
    const number = numbers.find(candidate => String(candidate) === req.params.desktop);
    if (!number) throw new NotFoundError('This desktop does not exist');
    return req.params.command === 'show' ? desktopWindows.show(workspaceId, number) : desktopWindows.open(workspaceId, [number]);
  }));

  return router;
}

module.exports = createWorkRouter;
