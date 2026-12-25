const express = require('express');
const path = require('path');
const { COCKPIT_DIR, listWorkspaces, findWorkspaceId, readWorkspaceConfig, readTaskSettings, readReportedLinks } = require('./workspaceFiles');
const { loadSources, loadClaudeSessions } = require('./loadWorkOverview');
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
const { createSessionStates } = require('./sessionStates');
const { createDesktopWindows, WindowsBusyError } = require('./desktopWindows');
const { findReviewTarget } = require('./reviewTarget');
const { loadReviewSources, createReviewSource } = require('./reviewSource');
const { readReviewResults, resultFileOf } = require('./reviewResults');
const { readReportParts } = require('./reviewReports');
const { readReviewNotes, saveReviewNote } = require('./reviewNotes');
const { buildReviewPage, buildReviewPrompt, buildAnswerCheckPrompt, isReviewedBefore } = require('./reviewModel');
const { createReviewExplainer } = require('./reviewExplainer');
const { readJson } = require('./jsonFiles');

class NotFoundError extends Error {}

function describeError(error, otherStatus) {
  if (error instanceof StateChangeError) return [error.status, { error: error.message, changed: error.changed, notChanged: error.notChanged }];
  if (error instanceof CleanupError) return [error.status, { error: error.message }];
  if (error instanceof NotFoundError) return [404, { error: error.message }];
  if (error instanceof ConflictError || error instanceof WindowsBusyError) return [409, { error: error.message }];
  return [error instanceof InputError ? 400 : otherStatus, { error: error.message }];
}

// `broadcast` sends a message to all open pages. `load`, `loadReviews`, `reviewsDir`, `loadQuery`, `startRunner`, `runnerUrl` and `desktopWindows` are replaced in tests, and so are the functions in `cleanupOptions`.
function createWorkRouter({
  cockpitDir = COCKPIT_DIR, load = id => loadSources(cockpitDir, id), loadReviews = id => loadReviewSources(cockpitDir, id),
  loadSessions = loadClaudeSessions, reviewsDir = path.join(cockpitDir, '..', 'reviews'), loadQuery, broadcast, startRunner = ensureRunner, runnerUrl = 'http://127.0.0.1:3457',
  desktopWindows = createDesktopWindows(), cleanupOptions = {}, sessionStartOptions = {}
} = {}) {
  const router = express.Router();
  const overview = createOverviewSource({ cockpitDir, load });
  const reviewSource = createReviewSource({ load: loadReviews });
  const explainer = createReviewExplainer({ cockpitDir, loadQuery, getSources: async id => (await reviewSource.get(id)).sources });
  const ranker = createRanker({
    cockpitDir, loadQuery, broadcast,
    getSources: overview.getSources,
    getGroups: async workspaceId => (await overview.getPages(workspaceId)).tasks.groups
  });

  async function requireRunner() {
    if (!await startRunner()) throw new Error('The program that runs Claude did not start. The reason may be in user_data/cockpit/runner.log.');
  }
  const sessionStart = createSessionStart({ cockpitDir, overview, requireRunner, runnerUrl, reviewsDir, ...sessionStartOptions });

  const getSessionStates = createSessionStates({
    loadSessions, runnerUrl,
    getFolders: async workspaceId => ((await readWorkspaceConfig(cockpitDir, workspaceId)).desktops || []).map(({ folder }) => folder)
  });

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

  // A decision on a PR review comment goes to a session of the PR's task: ?pr=2954&tasks=4446,4445&repo=IdentLockDatabase
  // Without such a task, the answer lists the desktops where a new session can start, with their number of active tasks.
  router.get('/review-target', answer(async req => {
    const pullRequestId = Number(req.query.pr);
    if (!Number.isInteger(pullRequestId) || pullRequestId <= 0) throw new InputError('"pr" must be the number of a pull request.');
    const taskIds = String(req.query.tasks || '').split(',').map(Number).filter(id => Number.isInteger(id) && id > 0);
    const workspaces = [];
    for (const { id: workspaceId } of await listWorkspaces(cockpitDir)) {
      const [pages, sources, { taskSettings }, { reportedLinks }, config] = await Promise.all([
        overview.getPages(workspaceId), overview.getSources(workspaceId), readTaskSettings(cockpitDir, workspaceId),
        readReportedLinks(cockpitDir, workspaceId), readWorkspaceConfig(cockpitDir, workspaceId)
      ]);
      const target = findReviewTarget({ pages, sources, taskSettings, reportedLinks, desktops: config.desktops }, { pullRequestId, taskIds });
      if (target) return { workspace: workspaceId, ...target };
      workspaces.push({ workspaceId, pages, config });
    }
    const withRepo = workspaces.find(({ config }) => (config.repos || []).some(repo => repo.repository === req.query.repo));
    const chosen = withRepo || workspaces[0];
    if (!chosen) return { workspace: null, task: null, pullRequest: null, sessions: [], desktops: [] };
    const activeCounts = new Map(chosen.pages.desktops.desktops.map(desktop => [desktop.number, desktop.tasks.length]));
    return {
      workspace: chosen.workspaceId, task: null, pullRequest: null, sessions: [],
      desktops: (chosen.config.desktops || []).map(({ number }) => ({ number, activeTasks: activeCounts.get(number) || 0 }))
    };
  }, 502));

  router.post('/:workspace/review-sessions', answer(async req => {
    const workspaceId = await findWorkspace(req);
    return sessionStart.startWithoutTask(openWorkspace(path.join(cockpitDir, workspaceId)), req.body || {});
  }, 502));

  // ---------- colleagues' PRs ----------

  // Only the sessions of the desktop folders, not all of My work. Without them the PRs are still worth showing.
  const findSessions = config => loadSessions((config.desktops || []).map(({ folder }) => folder)).then(({ sessions }) => sessions, () => []);

  // The review reports write these files, so a broken one must not hide the PRs
  function readReviewFile(name, problems) {
    try {
      return readJson(path.join(reviewsDir, name));
    } catch {
      problems.push(`user_data/reviews/${name} cannot be read, so the notes of the review reports are missing.`);
      return null;
    }
  }

  // A review session that wrote its result has posted its comments before, so DevOps is read again to show them too
  const isNewerThan = (results, sources) => Object.values(results).some(result => result.savedAt > Date.parse(sources.loadedAt));

  router.get('/:workspace/reviews', answer(async req => {
    const workspaceId = await findWorkspace(req);
    const { results: reviewResults, problems: resultProblems } = readReviewResults(reviewsDir);
    const { parts: reportParts, problems: reportProblems } = readReportParts(reviewsDir);
    let { sources, problem } = await reviewSource.get(workspaceId, req.query.refresh === '1');
    if (isNewerThan(reviewResults, sources)) ({ sources, problem } = await reviewSource.get(workspaceId, true));
    const { notes, problem: notesProblem } = readReviewNotes(path.join(cockpitDir, workspaceId));
    const problems = [problem, notesProblem, ...resultProblems, ...reportProblems];
    const page = buildReviewPage({
      sources,
      sessions: await findSessions(sources.config),
      explanations: explainer.readExplanations(workspaceId),
      reviewState: readReviewFile('review_state.json', problems) || {},
      sentDecisions: (readReviewFile('decisions.json', problems) || {}).decisions,
      reviewResults,
      reportParts,
      notes,
      now: Date.now()
    });
    return { ...page, explaining: explainer.stateOf(workspaceId), problem: problems.filter(Boolean).join(' ') || null };
  }, 502));

  router.patch('/:workspace/reviews/note', answer(async req => {
    saveReviewNote({ folder: path.join(cockpitDir, await findWorkspace(req)) }, req.body || {});
    return { ok: true };
  }));

  router.post('/:workspace/reviews/explain', answer(async req => {
    const workspaceId = await findWorkspace(req);
    explainer.start(workspaceId);
    return explainer.stateOf(workspaceId);
  }));

  // A session about PRs of colleagues gets in the way the least on the desktop with the fewest active tasks
  async function findEmptiestDesktop(workspaceId) {
    const { desktops } = (await overview.getPages(workspaceId)).desktops;
    const [emptiest] = [...desktops].sort((a, b) => a.tasks.length - b.tasks.length || a.number - b.number);
    if (!emptiest) throw new InputError('This workspace has no desktop where Claude could run.');
    return emptiest.number;
  }

  const readReviewRequest = body => {
    const { pullRequestIds, title, clientId } = body || {};
    if (!Array.isArray(pullRequestIds) || typeof title !== 'string' || !title.trim()) throw new InputError('"pullRequestIds" and "title" are needed.');
    return { pullRequestIds, clientId, shortTitle: title.replace(/\s+/g, ' ').trim().slice(0, 100) };
  };

  // A review session for one PR, also again after the author pushed. The other PRs of its change are only background.
  router.post('/:workspace/reviews/sessions', answer(async req => {
    const workspaceId = await findWorkspace(req);
    const { pullRequestIds, clientId, shortTitle } = readReviewRequest(req.body);
    if (pullRequestIds.length !== 1) throw new InputError('A review session reviews one PR, so send exactly one in "pullRequestIds".');
    // Fresh from DevOps, so that the session knows the user's newest vote and comment
    const { sources } = await reviewSource.get(workspaceId, true);
    const { results: reviewResults } = readReviewResults(reviewsDir);
    const { changes } = buildReviewPage({ sources, explanations: explainer.readExplanations(workspaceId), reviewResults, now: Date.now() });
    const change = changes.find(candidate => candidate.pullRequests.some(({ id }) => id === pullRequestIds[0]));
    if (!change) throw new InputError('This PR is no longer open. Refresh the page.');
    const pullRequest = change.pullRequests.find(({ id }) => id === pullRequestIds[0]);
    const others = change.pullRequests.filter(other => other !== pullRequest);
    const title = `${isReviewedBefore(pullRequest) || pullRequest.review ? 'Review again' : 'Review'}: ${shortTitle}`;
    const workspace = openWorkspace(path.join(cockpitDir, workspaceId));
    const desktop = await findEmptiestDesktop(workspaceId);
    const skillNames = await sessionStart.listSkillNames(workspace, desktop);
    const resultFile = resultFileOf(reviewsDir, pullRequest.id).replace(/\\/g, '/');
    // In the user's usual permission mode. The prompt lets it post only the findings it checked, and forbids voting
    // and changing code.
    const started = await sessionStart.startWithoutTask(workspace, {
      desktop, prompt: buildReviewPrompt(pullRequest, others, skillNames, resultFile), title, clientId
    });
    return { ...started, title };
  }, 502));

  // A session that checks the answers to the user's comments in these PRs, and resolves the comments that are fixed.
  // It runs in the user's usual permission mode, because the user wants it to finish the work without asking.
  router.post('/:workspace/reviews/answer-checks', answer(async req => {
    const workspaceId = await findWorkspace(req);
    const { pullRequestIds, clientId, shortTitle } = readReviewRequest(req.body);
    // Fresh from DevOps, so that an answer of the last minute is checked too
    const { sources } = await reviewSource.get(workspaceId, true);
    const pullRequests = buildReviewPage({ sources, now: Date.now() }).changes.flatMap(change => change.pullRequests)
      .filter(pullRequest => pullRequestIds.includes(pullRequest.id) && pullRequest.threads.some(thread => thread.isToCheck));
    if (!pullRequests.length) throw new InputError('No answer to your comments waits for a check in these PRs. Refresh the page.');
    const title = `Check answers: ${shortTitle}`;
    const workspace = openWorkspace(path.join(cockpitDir, workspaceId));
    const desktop = await findEmptiestDesktop(workspaceId);
    const skillNames = await sessionStart.listSkillNames(workspace, desktop);
    const started = await sessionStart.startWithoutTask(workspace, {
      desktop, prompt: buildAnswerCheckPrompt(pullRequests, path.join(reviewsDir, 'review_state.json'), skillNames), title, clientId
    });
    return { ...started, title };
  }, 502));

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

  // What each chat does right now. The pages ask every few seconds, so this reads nothing from DevOps.
  router.get('/:workspace/session-states', answer(async req => ({ sessions: await getSessionStates(await findWorkspace(req)) })));

  // A session that checks all active tasks and corrects their statuses
  router.get('/:workspace/task-check', answer(async req => {
    const workspaceId = await findWorkspace(req);
    return sessionStart.describeCheck(workspaceId, openWorkspace(path.join(cockpitDir, workspaceId)));
  }, 502));
  router.post('/:workspace/task-check', answer(async req => {
    const workspaceId = await findWorkspace(req);
    return sessionStart.startCheck(workspaceId, openWorkspace(path.join(cockpitDir, workspaceId)), req.body || {});
  }, 502));

  router.get('/:workspace/tasks/:key/start', answer(async req => sessionStart.describe(await findTaskOfRequest(req), req.query), 502));
  router.post('/:workspace/tasks/:key/sessions', answer(async req => sessionStart.start(await findTaskOfRequest(req), req.body || {}), 502));
  router.post('/:workspace/tasks/:key/merge-check', answer(async req => sessionStart.checkMerge(await findTaskOfRequest(req), req.body || {}), 502));
  router.post('/:workspace/tasks/:key/comment-fix', answer(async req => sessionStart.fixComments(await findTaskOfRequest(req), req.body || {}), 502));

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
