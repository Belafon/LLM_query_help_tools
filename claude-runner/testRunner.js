// Helpers for the tests: a runner on a free port with temporary folders and a fake Claude that the test controls
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WebSocket } = require('./packages');
const { startServer } = require('./server');
const { transcriptPath } = require('./transcript');

const WAIT_MS = 5000;

async function waitUntil(check, description) {
  const giveUpAt = Date.now() + WAIT_MS;
  for (;;) {
    const result = check();
    if (result) return result;
    if (Date.now() > giveUpAt) throw new Error(`Waited too long for ${description}`);
    await new Promise(resolve => { setTimeout(resolve, 5); });
  }
}

// ---------- a fake Claude ----------

// Like the real one, it reads one prompt at a time and the next one when the turn is finished
function createFakeProcess({ prompt, options }) {
  const outgoing = [];
  const queued = [];
  let isBusy = false;
  let wake = () => {};
  let isEnded = false;
  let failure = null;

  async function* readMessages() {
    for (;;) {
      while (outgoing.length) yield outgoing.shift();
      if (failure) throw failure;
      if (isEnded) return;
      await new Promise(resolve => { wake = resolve; });
    }
  }

  const fake = Object.assign(readMessages(), {
    options,
    isRunning: () => !isEnded && !failure,
    prompts: [],
    interruptCount: 0,
    flagSettings: [],
    emit: (...messages) => {
      outgoing.push(...messages);
      wake();
    },
    crash: () => {
      failure = new Error('exit code 1');
      wake();
    },
    finish: (extra = {}) => {
      fake.emit({ type: 'result', subtype: 'success', is_error: false, result: '', ...extra });
      isBusy = false;
      if (queued.length) startTurn(queued.shift());
    },
    interrupt: async () => { fake.interruptCount += 1; },
    setPermissionMode: async mode => ({ mode }),
    applyFlagSettings: async settings => { fake.flagSettings.push(settings); },
    close: () => {
      isEnded = true;
      wake();
    },
    ask: (toolName, input, extra = {}) => {
      const abort = new AbortController();
      const result = options.canUseTool(toolName, input, { signal: abort.signal, requestId: randomUUID(), toolUseID: 'tool-1', ...extra });
      return { result, abort: () => abort.abort() };
    }
  });
  function startTurn(message) {
    isBusy = true;
    fake.emit({ type: 'command_lifecycle', command_uuid: message.uuid, state: 'started' });
  }
  (async () => {
    for await (const message of prompt) {
      fake.prompts.push(message);
      if (isBusy) queued.push(message);
      else startTurn(message);
    }
  })();
  return fake;
}

const FIRST_PROCESS_ID = 5000;

function createFakeClaude() {
  const processes = [];
  return {
    processes,
    query: request => {
      const fake = Object.assign(createFakeProcess(request), { pid: FIRST_PROCESS_ID + processes.length });
      processes.push(fake);
      return fake;
    },
    waitForProcess: count => waitUntil(() => processes.length >= count && processes[count - 1], `process ${count}`)
  };
}

// ---------- messages of the SDK ----------

const textAnswer = (id, text, extra = {}) => ({
  type: 'assistant', uuid: randomUUID(), parent_tool_use_id: null, message: { id, model: 'some-model', content: [{ type: 'text', text }] }, ...extra
});
const toolUse = (id, toolUseId, name, input) => ({
  type: 'assistant', uuid: randomUUID(), parent_tool_use_id: null, message: { id, model: 'some-model', content: [{ type: 'tool_use', id: toolUseId, name, input }] }
});
const toolResult = (toolUseId, content, extra = {}) => ({
  type: 'user', uuid: randomUUID(), parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, ...extra }] }
});

// ---------- a page ----------

async function connectPage(port, sessionId, cwd, { isOpened = true, ...options } = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/live`, options);
  const received = [];
  let readUpTo = 0;
  socket.on('message', data => received.push(JSON.parse(data.toString())));
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const page = {
    received,
    send: message => socket.send(JSON.stringify({ sessionId, ...message })),
    prompt: (text, clientId = randomUUID()) => {
      page.send({ type: 'prompt', text, clientId });
      return clientId;
    },
    // Looks only at messages that came after the last found one
    next: (type, matches = () => true) => waitUntil(() => {
      const index = received.findIndex((message, position) => position >= readUpTo && message.type === type && matches(message));
      if (index === -1) return null;
      readUpTo = index + 1;
      return received[index];
    }, `"${type}"`),
    nextState: state => page.next('state', message => message.state === state),
    close: async () => {
      socket.close();
      await new Promise(resolve => { socket.once('close', resolve); });
    }
  };
  if (isOpened) page.send({ type: 'open', cwd });
  return page;
}

// ---------- a runner ----------

function createFolders(test) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'runner-')));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folders = { root, cockpitDir: path.join(root, 'cockpit'), projectsDir: path.join(root, 'projects'), desktop: path.join(root, 'App') };
  fs.mkdirSync(path.join(folders.cockpitDir, 'demo'), { recursive: true });
  fs.mkdirSync(folders.desktop);
  fs.writeFileSync(path.join(folders.cockpitDir, 'demo', 'workspace.json'), JSON.stringify({
    desktops: [{ number: 1, folder: folders.desktop }],
    copyFolders: [path.join(root, 'copies')],
    repos: [{ name: 'App', repository: 'App' }]
  }));
  return folders;
}

function writeTranscript(folders, entries, { cwd = folders.desktop, sessionId = randomUUID() } = {}) {
  const filePath = transcriptPath(folders.projectsDir, cwd, sessionId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
  return sessionId;
}

// Like "claude agents", which also lists the processes of the runner
function listOpenSessions(claude, openSessions) {
  const open = new Map(openSessions);
  for (const { pid, options } of claude.processes.filter(fake => fake.isRunning())) {
    const id = options.resume || options.sessionId;
    const { pids = [] } = open.get(id) || {};
    open.set(id, { isBusy: true, pids: [pid, ...pids] });
  }
  return open;
}

// `openSessions` are the ones in terminals: a map from the session id to { isBusy, pids }
async function startRunner(test, { folders = createFolders(test), openSessions = new Map(), ...options } = {}) {
  const claude = createFakeClaude();
  const logged = [];
  const server = await startServer({
    port: 0,
    cockpitDir: folders.cockpitDir,
    projectsDir: folders.projectsDir,
    file: path.join(folders.cockpitDir, 'runner-sessions.json'),
    readDefaultMode: () => 'default',
    readEffortSettings: () => ({ effort: 'xhigh', byModel: { 'some-model': 'medium' } }),
    idleMs: 60000,
    query: claude.query,
    listOpenSessions: async () => listOpenSessions(claude, openSessions),
    log: text => logged.push(text),
    ...options
  });
  test.after(() => server.stop());
  const url = `http://127.0.0.1:${server.port}`;
  return {
    ...server, claude, folders, openSessions, logged, url,
    connect: (sessionId, cwd = folders.desktop, pageOptions) => connectPage(server.port, sessionId, cwd, pageOptions),
    startSession: async (values = {}) => {
      const response = await fetch(`${url}/sessions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: folders.desktop, prompt: 'Start', ...values })
      });
      return { status: response.status, body: await response.json() };
    }
  };
}

module.exports = { startRunner, createFolders, writeTranscript, connectPage, waitUntil, textAnswer, toolUse, toolResult };
