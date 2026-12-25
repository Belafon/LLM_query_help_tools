// /api/sessions: the Sessions page, a library of all Claude sessions sorted into folders by what they are about.
// Described in user_data/cockpit/sessions-page.md, section 5.
const express = require('express');
const path = require('path');
const { COCKPIT_DIR } = require('../work/workspaceFiles');
const { loadAllClaudeSessions } = require('../work/loadWorkOverview');
const { claudeConfigDir } = require('../work/claudeSessions');
const { ensureRunner } = require('../work/runnerStarter');
const { askRunner } = require('../work/sessionStart');
const { InputError, ConflictError } = require('../work/taskSettings');
const { createDevopsClient } = require('../work/devopsClient');
const { readDefaultMode } = require('../../claude-runner/claudeOptions');
const { createFolderCheck } = require('../../claude-runner/allowedFolders');
const { readLibrary, changeLibrary, requireFolder, entryOf } = require('./library');
const {
  checkSessionId, createFolder, changeFolder, deleteFolder, addReference, changeReference, removeReference, moveSessions, describeSessionByUser
} = require('./libraryChanges');
const { recognizeReference } = require('./references');
const { whyNeverAllowed } = require('./folderGuard');
const { findGrants, requireConfirmedGrants, confirmGrants, rollBackGrants } = require('./folderGrants');
const { createUndoStore } = require('./undo');
const { readCockpitFacts } = require('./cockpitFacts');
const { buildLibraryView } = require('./sessionViews');
const { createSorter } = require('./sorter');
const { buildContext, readChosenCwd, pathKey, isExistingFolder } = require('./context');
const { listRoots, listFolder, listKnownFolders, openInFileManager } = require('./browse');

const MAX_ADDITIONAL_DIRECTORIES = 20;
const TITLE_LENGTH = 80;
// Sessions read other sessions with this script. Forward slashes work in every shell on Windows and Linux.
const HELPER_SCRIPT = path.join(__dirname, 'sessionText.js').replace(/\\/g, '/');

function describeError(error) {
  if (error instanceof ConflictError) return [409, { error: error.message }];
  if (error instanceof InputError) return [400, { error: error.message }];
  return [500, { error: error.message }];
}

const isOptionalBoolean = value => value === undefined || typeof value === 'boolean';

// The first line of the prompt, as the title of a new session
function titleOf(prompt, folder) {
  const line = prompt.split('\n').map(text => text.replace(/\s+/g, ' ').trim()).find(Boolean) || (folder ? folder.name : 'New session');
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line;
}

function describeSessionProblems({ unreadable = 0, isOpenStateKnown = true }) {
  return [
    unreadable ? `${unreadable} Claude session${unreadable === 1 ? '' : 's'} cannot be read, so the library may be incomplete.` : null,
    isOpenStateKnown ? null : 'Claude did not say which sessions are open, so all of them are shown as not open.'
  ].filter(Boolean).join(' ') || null;
}

// `broadcast` sends a message to all open pages. Everything else is replaced in tests: `loadSessions` (all sessions
// with their open state), `loadQuery` (Claude), `startRunner` and `runnerUrl` (the program that runs Claude),
// `isAllowedFolder` (the runner's folder rule), `openFolder` (Explorer or the file manager), `createDevops`.
function createSessionsRouter({
  cockpitDir = COCKPIT_DIR, loadSessions = loadAllClaudeSessions, loadQuery, broadcast = () => {},
  startRunner = ensureRunner, runnerUrl = 'http://127.0.0.1:3457', projectsDir = path.join(claudeConfigDir(), 'projects'),
  isAllowedFolder = createFolderCheck(cockpitDir, { projectsDir }), openFolder = openInFileManager, createDevops = createDevopsClient,
  claudeSettingsFile = path.join(claudeConfigDir(), 'settings.json'), helperScript = HELPER_SCRIPT, partSize
} = {}) {
  const router = express.Router();
  const undoStore = createUndoStore({ cockpitDir });
  // Folders where Claude may never work, also when the user asks: the home folder, a drive, Claude's folder, this data
  const guard = folder => whyNeverAllowed(folder, { cockpitDir });
  const readFacts = () => readCockpitFacts(cockpitDir);
  const sorter = createSorter({ cockpitDir, loadSessions, readFacts, loadQuery, broadcast, ...(partSize && { partSize }) });

  const answer = handle => async (req, res) => {
    try {
      res.json(await handle(req));
    } catch (error) {
      const [status, body] = describeError(error);
      if (status >= 500) console.error(`${req.method} /api/sessions${req.path} failed:`, error.message);
      res.status(status).json(body);
    }
  };

  // Every change can be undone, and all pages hear about it
  function change(action) {
    const { result, undo } = undoStore.change(action);
    if (undo) broadcast({ type: 'sessions-changed' });
    return { result, undo };
  }

  const bodyOf = req => (req.body && typeof req.body === 'object' ? req.body : {});

  // ---------- reading ----------

  router.get('/library', answer(async req => {
    const facts = readFacts();
    const sessionAnswer = await loadSessions();
    const library = readLibrary(cockpitDir);
    const devops = facts.devopsTemplates(`${req.protocol}://${req.get('host')}${req.baseUrl}/pull-requests/{id}`);
    return { ...buildLibraryView({ library, sessions: sessionAnswer.sessions, facts, sort: sorter.stateOf(), devops }), problem: describeSessionProblems(sessionAnswer) };
  }));

  // A PR number alone does not give its address, so this looks the PR up in DevOps (only reading) and forwards to it
  router.get('/pull-requests/:id', async (req, res) => {
    const id = Number(req.params.id);
    const { devopsConfig } = readFacts();
    try {
      if (!Number.isInteger(id) || id <= 0 || !devopsConfig) throw new Error('No workspace knows DevOps, or this is not a PR number.');
      const { repository } = await createDevops(devopsConfig).getPullRequest(id);
      res.redirect(302, `${devopsConfig.url.replace(/\/+$/, '')}/${encodeURIComponent(repository.project.name)}/_git/${encodeURIComponent(repository.name)}/pullrequest/${id}`);
    } catch (error) {
      res.status(404).type('text/plain').send(`PR ${req.params.id} could not be opened: ${error.message}`);
    }
  });

  // ---------- folders ----------

  router.post('/folders', answer(async req => {
    const { parentId = null, name, description } = bodyOf(req);
    const { result: folder, undo } = change(library => createFolder(library, { parentId, name, description }));
    return { folder, undo };
  }));

  router.patch('/folders/:id', answer(async req => {
    const { name, description, parentId, done } = bodyOf(req);
    return { undo: change(library => changeFolder(library, req.params.id, { name, description, parentId, done })).undo };
  }));

  router.delete('/folders/:id', answer(async req => ({ undo: change(library => deleteFolder(library, req.params.id)).undo })));

  router.post('/folders/:id/references', answer(async req => {
    const { kind, value, label, isWorkFolder } = bodyOf(req);
    if (!isOptionalBoolean(isWorkFolder)) throw new InputError('"isWorkFolder" must be true or false.');
    requireFolder(readLibrary(cockpitDir), req.params.id);
    // Checked on disk before the library is locked
    const recognized = await recognizeReference(value, kind, readFacts().repos);
    const { result: reference, undo } = change(library => addReference(library, req.params.id, recognized, { label, isWorkFolder, whyNeverAllowed: guard }));
    return { reference, undo };
  }));

  router.patch('/folders/:id/references/:refId', answer(async req => {
    const { isWorkFolder, label, confirm } = bodyOf(req);
    return { undo: change(library => changeReference(library, req.params.id, req.params.refId, { isWorkFolder, label, confirm }, { whyNeverAllowed: guard })).undo };
  }));

  router.delete('/folders/:id/references/:refId', answer(async req => ({
    undo: change(library => removeReference(library, req.params.id, req.params.refId)).undo
  })));

  // ---------- sessions ----------

  router.post('/move', answer(async req => {
    const { sessionIds, folderId = null } = bodyOf(req);
    return { undo: change(library => moveSessions(library, sessionIds, folderId)).undo };
  }));

  router.patch('/sessions/:id', answer(async req => ({
    undo: change(library => describeSessionByUser(library, req.params.id, bodyOf(req).about)).undo
  })));

  router.post('/sessions/:id/describe', answer(async req => {
    const sessionId = checkSessionId(req.params.id);
    const about = await sorter.describeOne(sessionId);
    const { undo } = change(library => {
      const entry = entryOf(library, sessionId);
      // The user may have written one while Claude was thinking
      if (entry.aboutBy === 'user' && entry.about) throw new ConflictError('You wrote this about line yourself in the meantime, so Claude did not change it.');
      Object.assign(entry, { about, aboutBy: 'claude', describedAt: new Date().toISOString(), describedInRun: null });
    });
    return { about, undo };
  }));

  router.post('/undo', answer(async req => {
    undoStore.undo(bodyOf(req).undo);
    broadcast({ type: 'sessions-changed' });
    return { ok: true };
  }));

  // ---------- sorting ----------

  router.get('/sort', answer(async () => sorter.stateOf()));
  router.post('/sort', answer(async () => sorter.start()));
  router.post('/sort/cancel', answer(async () => sorter.cancel()));
  router.post('/sort/undo', answer(async () => ({ ...sorter.undoLast(), sort: sorter.stateOf() })));

  // ---------- folders on disk ----------

  router.get('/browse', answer(async req => {
    const roots = await listRoots();
    const known = req.query.path ? [] : listKnownFolders((await loadSessions()).sessions, readFacts().desktopFolders);
    if (!req.query.path) return { path: null, parent: null, entries: [], roots, known };
    return { ...await listFolder(String(req.query.path), req.query.files === '1'), roots, known };
  }));

  router.post('/open-folder', answer(async req => openFolder(bodyOf(req).path)));

  // ---------- new sessions ----------

  async function prepareContext({ folderId = null, references, leaveOut, chosenCwd = null }) {
    const [library, { sessions }] = [readLibrary(cockpitDir), await loadSessions()];
    const facts = readFacts();
    const context = buildContext({ library, sessions, folderId, references, leaveOut, chosenCwd, devops: facts.devopsTemplates(null), helperScript });
    return { library, context };
  }

  const grantsOf = (cwd, additionalDirectories) => findGrants({ cwd, additionalDirectories, isAllowedFolder, whyNeverAllowed: guard });

  // `cwd` is the work folder that the user chose in the form, if any. Besides the text, the answer says which folders
  // the start would open to Claude for the first time (`grants`), and which of them it never may (`refused`).
  router.post('/context', answer(async req => {
    const { folderId, references, leaveOut, cwd } = bodyOf(req);
    const chosenCwd = readChosenCwd(cwd);
    const { context } = await prepareContext({ folderId, references, leaveOut, chosenCwd });
    const workFolder = chosenCwd || context.cwd;
    const { grants, refused } = await grantsOf(isExistingFolder(workFolder) ? path.resolve(workFolder) : null, context.additionalDirectories);
    return { ...context, grants, refused };
  }));

  function readFolderList(additionalDirectories) {
    if (additionalDirectories === undefined || additionalDirectories === null) return [];
    if (!Array.isArray(additionalDirectories) || additionalDirectories.length > MAX_ADDITIONAL_DIRECTORIES
      || !additionalDirectories.every(folder => typeof folder === 'string')) {
      throw new InputError(`"additionalDirectories" must be a list of at most ${MAX_ADDITIONAL_DIRECTORIES} folders.`);
    }
    const missing = additionalDirectories.find(folder => !isExistingFolder(folder));
    if (missing) throw new InputError(`${missing} does not exist on this PC.`);
    return additionalDirectories.map(folder => path.resolve(folder));
  }

  // The folders that the user confirmed in the form are added to the library folder as the user's references, which
  // the runner then allows (claude-runner/allowedFolders.js). Returns a function that takes exactly that back.
  function confirmFolders(folder, grants) {
    if (!grants.length) return () => {};
    const changes = changeLibrary(cockpitDir, library => confirmGrants(library, folder.id, grants, guard));
    broadcast({ type: 'sessions-changed' });
    return () => {
      try {
        changeLibrary(cockpitDir, library => rollBackGrants(library, folder.id, changes));
        broadcast({ type: 'sessions-changed' });
      } catch (error) {
        console.error('The folders of a failed start could not be taken back:', error.message);
      }
    };
  }

  // `allowFolders` true says that the user confirmed in the form the folders that Claude may not use yet
  router.post('/start', answer(async req => {
    const { folderId = null, prompt, cwd, additionalDirectories, references, leaveOut, model, effort, mode, clientId, allowFolders } = bodyOf(req);
    if (!clientId) throw new InputError('"clientId" is missing.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new InputError('The prompt is empty.');
    if (!isExistingFolder(cwd)) throw new InputError(typeof cwd === 'string' && cwd ? `${cwd} does not exist on this PC.` : 'Choose the folder where Claude works.');
    const workFolder = path.resolve(cwd);
    const folders = readFolderList(additionalDirectories).filter(folder => pathKey(folder) !== pathKey(workFolder));
    const { library, context } = await prepareContext({ folderId, references, leaveOut, chosenCwd: workFolder });
    const folder = folderId && folderId !== 'unsorted' ? requireFolder(library, folderId) : null;
    const { grants, refused } = await grantsOf(workFolder, folders);
    if (refused.length) throw new InputError(refused.map(({ reason }) => reason).join(' '));
    requireConfirmedGrants(folder, grants, allowFolders);
    const rollBack = confirmFolders(folder, grants);
    const title = titleOf(prompt, folder);
    let sessionId;
    try {
      if (!await startRunner()) throw new Error('The program that runs Claude did not start. The reason may be in user_data/cockpit/runner.log.');
      sessionId = await askRunner(runnerUrl, {
        cwd: workFolder, additionalDirectories: folders, title, prompt: context.text ? `${context.text}\n\n${prompt.trim()}` : prompt.trim(),
        mode: mode || readDefaultMode(claudeSettingsFile), model, effort, clientId
      });
    } catch (error) {
      rollBack();
      throw error;
    }
    // Placed by the user at once, so that a sort never moves it
    if (folder) {
      changeLibrary(cockpitDir, current => {
        if (current.folders.some(({ id }) => id === folder.id)) {
          Object.assign(entryOf(current, sessionId), { folderId: folder.id, placedBy: 'user', placedAt: new Date().toISOString(), placedInRun: null });
        }
      });
      broadcast({ type: 'sessions-changed' });
    }
    return { sessionId, cwd: workFolder, title };
  }));

  return router;
}

module.exports = createSessionsRouter;
