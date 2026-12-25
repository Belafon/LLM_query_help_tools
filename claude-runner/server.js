// The HTTP and WebSocket interface for the page. Described in user_data/cockpit/step5-contract.md.
const http = require('http');
const { express, cors, WebSocket } = require('./packages');
const { LOOPBACK_HOST, corsOptions, isAllowedRequest, requireLocalAccess } = require('../backend/localAccess');
const { connectPage } = require('./pageConnection');
const { createSessions } = require('./sessions');
const { createFolderCheck } = require('./allowedFolders');
const { MODES, EFFORTS } = require('./claudeOptions');
const UserError = require('./userError');
const { isUuid } = require('./uuid');

const VERSION = 1;
const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;
// A prompt can contain several screenshots
const MAX_PROMPT_BYTES = 40 * 1024 * 1024;
const OPEN_SESSIONS_CHECK_MS = 5000;

const isOptionalText = value => value === undefined || value === null || typeof value === 'string';

async function readNewSession(body, isAllowedFolder) {
  const { cwd, prompt, additionalDirectories, mode, model, effort, title, clientId } = body || {};
  if (typeof prompt !== 'string' || !prompt.trim()) throw new UserError('The prompt is empty.');
  if (mode && !MODES.includes(mode)) throw new UserError('This mode is not known.');
  if (effort && !EFFORTS.includes(effort)) throw new UserError('This effort is not known.');
  if (!isOptionalText(model) || !isOptionalText(title)) throw new UserError('The model and the title must be texts.');
  if (clientId !== undefined && !isUuid(clientId)) throw new UserError('clientId must be a UUID.');
  if (additionalDirectories && !Array.isArray(additionalDirectories)) throw new UserError('additionalDirectories must be a list.');
  const areAllowed = await Promise.all([
    isAllowedFolder(cwd), ...(additionalDirectories || []).map(folder => isAllowedFolder(folder, { isAdditional: true }))
  ]);
  if (areAllowed.includes(false)) throw new UserError('This folder does not belong to a workspace.', 403);
  return { cwd, prompt, additionalDirectories, mode, model, effort, title, clientId };
}

function createApp({ sessions, isAllowedFolder, log }) {
  const app = express();
  app.use(requireLocalAccess);
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (req, res) => res.json({ ok: true, version: VERSION, sessions: sessions.countRunning() }));

  app.get('/sessions', (req, res) => res.json(sessions.list()));

  app.get('/sessions/:id/messages', async (req, res, next) => {
    try {
      const { cwd, before } = req.query;
      if (!sessions.get(req.params.id) && !await isAllowedFolder(cwd, { sessionId: req.params.id })) throw new UserError('This folder does not belong to a workspace.', 403);
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
      res.json(await sessions.open(req.params.id, cwd).readOlderMessages({ before, limit }));
    } catch (error) {
      next(error);
    }
  });

  app.post('/sessions', async (req, res, next) => {
    try {
      const session = await sessions.create(await readNewSession(req.body, isAllowedFolder));
      res.status(201).json({ id: session.id });
    } catch (error) {
      next(error);
    }
  });

  // Express recognizes an error handler by its four parameters
  app.use((error, req, res, next) => {
    const isExpected = error instanceof UserError;
    if (!isExpected) log(`Problem with ${req.method} ${req.path}: ${error.name} ${error.code || ''}`);
    res.status(error.status || 500).json({ error: isExpected ? error.message : `The runner could not do this: ${error.message}` });
  });
  return app;
}

// Resolves when the runner listens. `options` are { port, cockpitDir, log } and the ones of createSessions.
async function startServer({ port, cockpitDir, log, ...sessionOptions }) {
  const sessions = createSessions({ ...sessionOptions, log });
  // The transcripts let a session of the Sessions page be opened in its own folder
  const context = { sessions, isAllowedFolder: createFolderCheck(cockpitDir, { projectsDir: sessionOptions.projectsDir }), log };
  const server = http.createServer(createApp(context));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, LOOPBACK_HOST, resolve);
  });

  const webSockets = new WebSocket.Server({
    server, path: '/live', maxPayload: MAX_PROMPT_BYTES, verifyClient: ({ req }) => isAllowedRequest(req)
  });
  webSockets.on('connection', socket => connectPage(socket, context));
  const openSessionsTimer = setInterval(() => sessions.updateOpenElsewhere(), OPEN_SESSIONS_CHECK_MS);

  return {
    port: server.address().port,
    sessions,
    stop: async () => {
      clearInterval(openSessionsTimer);
      await sessions.closeAll();
      webSockets.clients.forEach(client => client.terminate());
      await new Promise(resolve => { server.close(resolve); });
    }
  };
}

module.exports = { startServer };
