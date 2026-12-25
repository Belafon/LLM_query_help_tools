// Run: node --test "claude-runner/*.test.js"
// The whole runner over HTTP and WebSocket, with a fake Claude.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { startRunner, createFolders, writeTranscript, waitUntil, textAnswer, toolUse, toolResult } = require('./testRunner');
const { defaultEffortOf, readEffortSettings } = require('./claudeOptions');
const Session = require('./session');

const at = second => `2026-01-01T10:00:${String(second).padStart(2, '0')}.000Z`;
const savedPrompt = (text, second) => ({ parentUuid: null, type: 'user', uuid: randomUUID(), timestamp: at(second), message: { role: 'user', content: text } });
const savedAnswer = (id, text, second) => ({ parentUuid: 'p', type: 'assistant', uuid: randomUUID(), timestamp: at(second), message: { id, model: 'some-model', content: [{ type: 'text', text }], usage: { input_tokens: 5 } } });

// A new session whose first prompt was already answered
async function openSession(t, options) {
  const runner = await startRunner(t, options);
  const { body: { id } } = await runner.startSession();
  const claude = await runner.claude.waitForProcess(1);
  await waitUntil(() => claude.prompts.length === 1, 'the first prompt');
  claude.finish();
  const page = await runner.connect(id);
  await page.nextState('idle');
  await page.next('messages');
  return { runner, id, claude, page };
}

// ---------- access ----------

function request(port, requestPath, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: requestPath, headers }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
}

test('refuses foreign websites over HTTP and WebSocket', async t => {
  const runner = await startRunner(t);
  assert.equal(await request(runner.port, '/health', {}), 200);
  assert.equal(await request(runner.port, '/health', { origin: 'http://localhost:3000' }), 200);
  for (const headers of [{ origin: 'https://example.com' }, { host: 'example.com' }]) {
    assert.equal(await request(runner.port, '/health', headers), 403);
    await assert.rejects(runner.connect(randomUUID(), undefined, { headers }), /401/);
  }
  await assert.doesNotReject(runner.connect(randomUUID(), undefined, { headers: { origin: 'http://localhost:3000' } }));
});

test('the page of the app may read the answers', async t => {
  const runner = await startRunner(t);
  const response = await fetch(`${runner.url}/health`, { headers: { origin: 'http://localhost:3000' } });
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:3000');
  assert.deepEqual(await response.json(), { ok: true, version: 1, sessions: 0 });
});

test('refuses folders outside of the workspaces', async t => {
  const runner = await startRunner(t);
  const { root, desktop } = runner.folders;
  fs.mkdirSync(path.join(root, 'App2'));
  for (const cwd of [root, path.join(root, 'App2'), `${desktop}/../App2`, path.join(desktop, 'missing'), '.', null]) {
    assert.equal((await runner.startSession({ cwd })).status, 403, cwd);
    const page = await runner.connect(randomUUID(), cwd);
    assert.match((await page.next('error')).message, /does not belong to a workspace/);
  }
  assert.equal((await runner.startSession({ additionalDirectories: [root] })).status, 403);
  assert.equal((await fetch(`${runner.url}/sessions/${randomUUID()}/messages?cwd=${encodeURIComponent(root)}`)).status, 403);
  assert.equal(runner.claude.processes.length, 0);
});

test('the folder with the shared skills can be given to a session, but Claude cannot run in it', async t => {
  const folders = createFolders(t);
  const skillsFolder = path.join(folders.root, 'skills');
  fs.mkdirSync(skillsFolder);
  const configFile = path.join(folders.cockpitDir, 'demo', 'workspace.json');
  fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), skillsFolder }));
  const runner = await startRunner(t, { folders });
  assert.equal((await runner.startSession({ cwd: skillsFolder })).status, 403);
  assert.equal((await runner.startSession({ additionalDirectories: [skillsFolder] })).status, 201);
  assert.deepEqual(runner.claude.processes.map(({ options }) => options.additionalDirectories), [[skillsFolder]]);
});

test('a second start with the same clientId gives the same session', async t => {
  const runner = await startRunner(t);
  const clientId = randomUUID();
  const answers = await Promise.all([runner.startSession({ clientId }), runner.startSession({ clientId })]);
  answers.push(await runner.startSession({ clientId }));
  assert.deepEqual(answers.map(({ status }) => status), [201, 201, 201]);
  assert.equal(new Set(answers.map(({ body }) => body.id)).size, 1);
  const claude = await runner.claude.waitForProcess(1);
  await waitUntil(() => claude.prompts.length, 'the prompt');
  assert.deepEqual([runner.claude.processes.length, claude.prompts.map(({ uuid }) => uuid)], [1, [clientId]]);

  assert.notEqual((await runner.startSession({ clientId: randomUUID() })).body.id, answers[0].body.id);
  assert.equal((await runner.startSession({ clientId: 'click' })).status, 400);
});

test('allows copies of the repos of a workspace, but not other projects next to them', async t => {
  const folders = createFolders(t);
  const createCopy = (name, url) => {
    const gitFolder = path.join(folders.root, 'copies', name, '.git');
    fs.mkdirSync(gitFolder, { recursive: true });
    fs.writeFileSync(path.join(gitFolder, 'config'), `[remote "origin"]\n\turl = ${url}\n`);
    return path.join(folders.root, 'copies', name);
  };
  const runner = await startRunner(t, { folders });
  assert.equal((await runner.startSession({ cwd: createCopy('one', 'https://host/App') })).status, 201);
  assert.equal((await runner.startSession({ cwd: createCopy('two', 'https://host/Private') })).status, 403);
});

test('an invalid session id never becomes a path', async t => {
  const runner = await startRunner(t);
  const page = await runner.connect('../../secret');
  assert.match((await page.next('error')).message, /not the id/);
});

// ---------- prompts ----------

test('a new session starts Claude and shows its answer while it is written', async t => {
  const runner = await startRunner(t);
  const { status, body: { id } } = await runner.startSession({ prompt: 'Hello', mode: 'plan', model: 'some-model', title: 'Greeting' });
  assert.equal(status, 201);
  const claude = await runner.claude.waitForProcess(1);
  const { env, canUseTool, cwd, ...options } = claude.options;
  assert.deepEqual(options, {
    sessionId: id, model: 'some-model', title: 'Greeting', permissionMode: 'plan', includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code' }, settingSources: ['user', 'project', 'local'],
    extraArgs: { chrome: null }, settings: { idleCompaction: false, effortLevel: 'medium' }
  });

  const page = await runner.connect(id);
  assert.equal((await page.next('state')).state, 'working');
  const { messages } = await page.next('messages');
  assert.deepEqual(messages.map(message => [message.role, message.parts]), [['user', [{ type: 'text', text: 'Hello' }]]]);

  const stream = event => ({ type: 'stream_event', parent_tool_use_id: null, event });
  claude.emit(
    stream({ type: 'message_start', message: { id: 'm1', usage: { input_tokens: 1, cache_read_input_tokens: 20, cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 300 } } } }),
    stream({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Hm' } }),
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Good ' } }),
    stream({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'mor' } })
  );
  assert.deepEqual(await page.next('delta'), { sessionId: id, type: 'delta', messageId: 'm1', partIndex: 0, text: 'Good ' });
  await page.next('delta');

  // A page that opens now gets the text so far
  const second = await runner.connect(id);
  assert.deepEqual((await second.next('messages')).messages[1].parts, [{ type: 'text', text: 'Good mor' }]);

  claude.emit(textAnswer('m1', 'Good morning'), stream({ type: 'message_delta', usage: { output_tokens: 4000 } }));
  claude.finish();
  assert.deepEqual((await page.next('message')).message.parts, [{ type: 'text', text: 'Good morning' }]);
  const { usage } = await page.nextState('idle');
  assert.equal(usage.tokens, 4321);
  const minutesLeft = (Date.parse(usage.cacheWarmUntil) - Date.now()) / 60000;
  assert.ok(minutesLeft > 59 && minutesLeft <= 60, String(minutesLeft));
});

test('the same prompt is sent only once, also after a restart of the runner', async t => {
  const { runner, id, claude, page } = await openSession(t);
  const clientId = randomUUID();
  page.prompt('Again', clientId);
  page.prompt('Again', clientId);
  const second = await runner.connect(id);
  second.prompt('Again', clientId);
  page.prompt('Something else');
  await waitUntil(() => claude.prompts.length >= 3, 'the prompts');
  assert.deepEqual(claude.prompts.map(prompt => prompt.message.content[0].text), ['Start', 'Again', 'Something else']);
  assert.equal(claude.prompts[1].uuid, clientId);

  const restarted = await startRunner(t, { folders: runner.folders });
  const after = await restarted.connect(id);
  after.prompt('Again', clientId);
  after.prompt('New');
  const newClaude = await restarted.claude.waitForProcess(1);
  await waitUntil(() => newClaude.prompts.length, 'the new prompt');
  assert.deepEqual(newClaude.prompts.map(prompt => prompt.message.content[0].text), ['New']);
});

test('a prompt during an answer is queued and then answered', async t => {
  const { claude, page } = await openSession(t);
  page.prompt('First');
  await page.nextState('working');
  const second = page.prompt('Second');
  assert.equal((await page.next('state', state => state.queued === 1)).state, 'working');
  // Claude reads a queued prompt while it still works on the first one
  claude.emit({ ...textAnswer('m2', 'Both'), user_message_uuids: [second] });
  assert.equal((await page.next('state', state => state.queued === 0)).state, 'working');
  page.prompt('Third');
  await page.next('state', state => state.queued === 1);
  await waitUntil(() => claude.prompts.length === 4, 'the prompts');
  claude.finish();
  claude.finish();
  assert.equal((await page.next('state', state => state.queued === 0)).state, 'working');
  claude.finish();
  await page.nextState('idle');
});

test('a queued prompt stays visible after a reload, also when Claude worked on in the meantime', async t => {
  const runner = await startRunner(t);
  const now = () => new Date().toISOString();
  const entries = [{ ...savedPrompt('Hello', 1) }, { ...savedAnswer('m1', 'Hi', 2) }];
  const id = writeTranscript(runner.folders, entries);
  const page = await runner.connect(id);
  await page.next('messages');
  page.prompt('First');
  const claude = await runner.claude.waitForProcess(1);
  await waitUntil(() => claude.prompts.length === 1, 'the first prompt');
  const clientId = page.prompt('Queued');
  await page.next('state', state => state.queued === 1);
  await new Promise(resolve => { setTimeout(resolve, 5); });

  writeTranscript(runner.folders, [...entries, { ...savedAnswer('m2', 'Step two', 3), timestamp: now() }], { sessionId: id });
  const reloaded = await runner.connect(id);
  const { messages } = await reloaded.next('messages');
  assert.equal(messages[messages.length - 1].id, clientId);
});

test('images reach Claude, and the page sees that they were there', async t => {
  const { claude, page } = await openSession(t);
  page.send({ type: 'prompt', clientId: randomUUID(), text: 'What is this?', images: [{ mediaType: 'image/png', data: 'AAAA' }] });
  const { message } = await page.next('message');
  assert.deepEqual(message.parts.map(part => part.text), ['What is this?', '[Image]']);
  await waitUntil(() => claude.prompts.length === 2, 'the prompt');
  assert.deepEqual(claude.prompts[1].message.content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
});

test('a space before a command is left out, so that Claude Code runs the command', async t => {
  const { claude, page } = await openSession(t);
  page.send({ type: 'prompt', clientId: randomUUID(), text: ' /context' });
  page.send({ type: 'prompt', clientId: randomUUID(), text: ' /c/Users/x is a folder' });
  await waitUntil(() => claude.prompts.length === 3, 'the prompts');
  assert.deepEqual(claude.prompts.slice(1).map(prompt => prompt.message.content[0].text), ['/context', ' /c/Users/x is a folder']);
});

test('unusable messages are refused with a clear sentence', async t => {
  const { page } = await openSession(t);
  for (const [message, expected] of [
    [{ type: 'prompt', text: ' ', clientId: randomUUID() }, /empty/],
    [{ type: 'prompt', text: 'Hi', clientId: 'one' }, /clientId/],
    [{ type: 'prompt', text: '/clear', clientId: randomUUID() }, /not possible here/],
    [{ type: 'prompt', text: 'Hi', clientId: randomUUID(), images: [{ mediaType: 'text/html', data: 'x' }] }, /image/],
    [{ type: 'mode', mode: 'bypassPermissions' }, /mode/],
    [{ type: 'effort', effort: 'huge' }, /effort/],
    [{ type: 'constructor' }, /not known/],
    [{ type: 'stop', sessionId: randomUUID() }, /Open the session first/]
  ]) {
    page.send(message);
    assert.match((await page.next('error')).message, expected);
  }
});

test('a problem that Claude recovered from is not shown as failed', async t => {
  const { claude, page } = await openSession(t);
  page.prompt('Hi');
  await waitUntil(() => claude.prompts.length === 2, 'the prompt');
  claude.emit({ ...textAnswer('m1', 'Overloaded'), error: 'overloaded' }, textAnswer('m2', 'Hello'));
  claude.finish();
  assert.equal((await page.nextState('idle')).lastError, null);
});

test('a session that is closed while it starts does not stay open', async t => {
  const { runner, page } = await openSession(t);
  page.send({ type: 'close' });
  page.prompt('Hi');
  page.send({ type: 'close' });
  await runner.claude.waitForProcess(2);
  await waitUntil(() => runner.sessions.countRunning() === 0, 'the end of the process');
});

// ---------- requests ----------

const RULE = { type: 'addRules', behavior: 'allow', destination: 'localSettings', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }] };

test('permission: allow, always allow, refuse', async t => {
  const { claude, page } = await openSession(t);
  for (const [answer, expected] of [
    [{ decision: 'allow' }, { behavior: 'allow' }],
    [{ decision: 'allowAlways' }, { behavior: 'allow', updatedPermissions: [RULE] }],
    [{ decision: 'deny', message: 'Use yarn' }, { behavior: 'deny', message: 'Use yarn' }],
    [{ decision: 'deny' }, { behavior: 'deny', message: 'The user refused this.' }]
  ]) {
    const { result } = claude.ask('Bash', { command: 'npm test', description: 'Run the tests' }, { suggestions: [RULE] });
    const request = await page.next('request');
    assert.deepEqual([request.kind, request.title, request.input, request.alwaysAllow], ['permission', 'Run the tests', 'npm test', ['Bash(npm test:*) (saved for this folder)']]);
    assert.equal((await page.nextState('waitingForYou')).waitingFor, 'permission');
    page.send({ type: 'answer', requestId: request.requestId, ...answer });
    assert.deepEqual(await result, expected);
    assert.equal((await page.next('requestDone')).requestId, request.requestId);
    await page.nextState('idle');
  }
});

test('always allow is not possible when Claude says that it would allow too much', async t => {
  const { claude, page } = await openSession(t);
  const { result } = claude.ask('Bash', { command: 'x' }, { suggestions: [RULE], suppressAlwaysAllowRule: true });
  const { requestId, alwaysAllow } = await page.next('request');
  assert.deepEqual(alwaysAllow, []);
  page.send({ type: 'answer', requestId, decision: 'allowAlways' });
  assert.deepEqual(await result, { behavior: 'allow' });
});

test('a question waits while no page is connected, and any window can answer it once', async t => {
  const { runner, id, claude, page } = await openSession(t);
  const input = { questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] };
  const { result } = claude.ask('AskUserQuestion', input);
  const request = await page.next('request');
  assert.deepEqual([request.kind, request.questions], ['question', input.questions]);
  await page.close();

  const [first, second] = [await runner.connect(id), await runner.connect(id)];
  assert.equal((await first.next('state')).state, 'waitingForYou');
  assert.equal((await first.next('request')).requestId, request.requestId);
  await second.next('request');

  first.send({ type: 'answer', requestId: request.requestId, decision: 'allow' });
  assert.match((await first.next('error')).message, /answer to the question is missing/);
  first.send({ type: 'answer', requestId: request.requestId, decision: 'allow', answers: { 'Which colour?': 'Blue' } });
  assert.deepEqual(await result, { behavior: 'allow', updatedInput: { ...input, answers: { 'Which colour?': 'Blue' } } });
  await second.next('requestDone');
  second.send({ type: 'answer', requestId: request.requestId, decision: 'deny' });
  assert.equal((await second.next('requestDone')).requestId, request.requestId);
});

test('a plan can be approved with a mode, or refused with a reason', async t => {
  const { claude, page } = await openSession(t);
  const approved = claude.ask('ExitPlanMode', { plan: '1. Do it' });
  const request = await page.next('request');
  assert.deepEqual([request.kind, request.plan], ['plan', '1. Do it']);
  page.send({ type: 'answer', requestId: request.requestId, decision: 'allow', mode: 'acceptEdits' });
  assert.deepEqual(await approved.result, { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] });

  const refused = claude.ask('ExitPlanMode', { plan: '1. Do it' }, { requestId: 'r2' });
  await page.next('request');
  page.send({ type: 'answer', requestId: 'r2', decision: 'deny', message: 'Smaller steps' });
  assert.deepEqual(await refused.result, { behavior: 'deny', message: 'Smaller steps' });
});

// ---------- stop, mode, close ----------

test('stop ends the answer and takes an open request back', async t => {
  const { claude, page } = await openSession(t);
  page.prompt('Long work');
  claude.emit(toolUse('m1', 'tool-9', 'Bash', { command: 'sleep 100' }));
  assert.equal((await page.next('message', ({ message }) => message.id === 'm1')).message.parts[0].isRunning, true);
  const { result, abort } = claude.ask('Bash', { command: 'sleep 100' });
  await page.next('request');

  page.send({ type: 'stop' });
  await waitUntil(() => claude.interruptCount === 1, 'the interrupt');
  abort();
  assert.equal((await result).behavior, 'deny');
  await page.next('requestDone');
  claude.finish({ subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools', errors: ['x'] });
  assert.equal((await page.next('message')).message.parts[0].isRunning, false);
  assert.equal((await page.nextState('idle')).lastError, null);
});

test('the mode can be changed with and without a running Claude', async t => {
  const { runner, id, claude, page } = await openSession(t);
  page.send({ type: 'mode', mode: 'acceptEdits' });
  await page.next('state', state => state.mode === 'acceptEdits');
  claude.emit({ type: 'system', subtype: 'status', status: null, permissionMode: 'plan' });
  await page.next('state', state => state.mode === 'plan');
  page.send({ type: 'close' });
  page.send({ type: 'mode', mode: 'auto' });
  await page.next('state', state => state.mode === 'auto');
  page.prompt('Go on');
  assert.equal((await runner.claude.waitForProcess(2)).options.permissionMode, 'auto');
  assert.equal((await (await fetch(`${runner.url}/sessions`)).json()).find(session => session.id === id).mode, 'auto');
});

test('a new session runs Opus 5.6 with extra high effort, unless the page chose otherwise', async t => {
  const runner = await startRunner(t);
  await runner.startSession({ prompt: 'Hello' });
  const { options } = await runner.claude.waitForProcess(1);
  assert.deepEqual([options.model, options.settings.effortLevel], ['claude-opus-5-6', 'xhigh']);

  const { body } = await runner.startSession({ prompt: 'Hello', effort: 'low' });
  assert.equal((await runner.claude.waitForProcess(2)).options.settings.effortLevel, 'low');
  assert.equal((await (await fetch(`${runner.url}/sessions`)).json()).find(session => session.id === body.id).effort, 'low');
  assert.match((await runner.startSession({ prompt: 'Hello', effort: 'huge' })).body.error, /effort/);
});

test('the default effort is the one of the model in the Claude settings, else the general one', t => {
  const file = path.join(createFolders(t).root, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({
    effortLevel: 'high',
    modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' }, 'claude-sonnet-5-5': { effortLevel: 'huge' }, other: null }
  }));
  const settings = readEffortSettings(file);
  assert.deepEqual(settings, { effort: 'high', byModel: { 'claude-opus-5-5': 'xhigh' } });
  assert.equal(defaultEffortOf(settings, 'claude-opus-5-5'), 'xhigh');
  assert.equal(defaultEffortOf(settings, 'claude-sonnet-5-5'), 'high');
  assert.deepEqual(readEffortSettings(path.join(path.dirname(file), 'missing.json')), { effort: 'xhigh', byModel: {} });
});

test('sessions started here have their own effort for Opus 5.6, sessions from a terminal the one of the Claude settings', () => {
  const settings = { effort: 'medium', byModel: { 'claude-opus-5-6': 'high', 'claude-opus-5-5': 'low' } };
  const effortOf = (saved, model) => new Session('id', { cwd: 'C:/App', model, ...saved }, { projectsDir: 'C:/projects', readEffortSettings: () => settings }).effort;
  assert.equal(effortOf({ isStartedHere: true }), 'xhigh');
  assert.equal(effortOf({ isStartedHere: true }, 'claude-opus-5-6'), 'xhigh');
  assert.equal(effortOf({ isStartedHere: true, effort: 'low' }, 'claude-opus-5-6'), 'low');
  assert.equal(effortOf({ isStartedHere: true }, 'claude-opus-5-5'), 'low');
  assert.equal(effortOf({}, 'claude-opus-5-6'), 'high');
});

test('the effort can be changed with and without a running Claude', async t => {
  const { runner, claude, page } = await openSession(t);
  assert.equal((await runner.claude.waitForProcess(1)).options.settings.effortLevel, 'xhigh');
  page.send({ type: 'effort', effort: 'high' });
  await page.next('state', state => state.effort === 'high');
  assert.deepEqual(claude.flagSettings, [{ effortLevel: 'high' }]);
  page.send({ type: 'close' });
  page.send({ type: 'effort', effort: 'xhigh' });
  await page.next('state', state => state.effort === 'xhigh');
  page.prompt('Go on');
  assert.equal((await runner.claude.waitForProcess(2)).options.settings.effortLevel, 'xhigh');
  assert.deepEqual(claude.flagSettings, [{ effortLevel: 'high' }]);
});

test('an idle process ends by itself, but not with an open question or a background task', async t => {
  const { runner, claude, page } = await openSession(t, { idleMs: 60 });
  const isRunning = async () => (await (await fetch(`${runner.url}/health`)).json()).sessions === 1;
  const wait = () => new Promise(resolve => { setTimeout(resolve, 150); });

  claude.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'b', ambient: false }] });
  await wait();
  const { result } = claude.ask('Bash', { command: 'x' });
  const { requestId } = await page.next('request');
  claude.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  await wait();
  assert.equal(await isRunning(), true);

  page.send({ type: 'answer', requestId, decision: 'allow' });
  await result;
  await wait();
  assert.equal(await isRunning(), false);
  page.prompt('Are you there?');
  await runner.claude.waitForProcess(2);
});

test('the page sees the running background tasks with their progress, without watchers and tasks in the foreground', async t => {
  const { claude, page } = await openSession(t);
  claude.emit({
    type: 'system', subtype: 'background_tasks_changed', tasks: [
      { task_id: 'a', task_type: 'local_agent', subagent_type: 'Explore', description: 'Find the callers' },
      { task_id: 'w', task_type: 'monitor', description: 'Watch the build', ambient: true }
    ]
  });
  const [task] = (await page.next('state', state => state.backgroundTasks.length === 1)).backgroundTasks;
  assert.deepEqual({ ...task, startedAt: typeof task.startedAt }, {
    id: 'a', type: 'local_agent', agentType: 'Explore', description: 'Find the callers', parentId: null,
    startedAt: 'string', toolUses: 0, lastTool: null, summary: null
  });

  claude.emit({ type: 'system', subtype: 'task_progress', task_id: 'f', description: 'In the foreground', usage: { tool_uses: 9 } });
  claude.emit({ type: 'system', subtype: 'task_progress', task_id: 'a', description: 'Find the callers', usage: { tool_uses: 3 }, last_tool_name: 'Grep' });
  const [progressed] = (await page.next('state', state => state.backgroundTasks[0]?.toolUses === 3)).backgroundTasks;
  assert.deepEqual([progressed.lastTool, progressed.startedAt], ['Grep', task.startedAt]);

  claude.emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
  await page.next('state', state => state.backgroundTasks.length === 0);
});

// ---------- sessions from a terminal ----------

const TERMINAL = { isBusy: false, pids: [1] };

test('continues a session of a terminal and leaves the choice of the model to Claude', async t => {
  const folders = createFolders(t);
  const sessionId = writeTranscript(folders, [savedPrompt('Old question', 1), savedAnswer('m1', 'Old answer', 2)]);
  const runner = await startRunner(t, { folders });
  const page = await runner.connect(sessionId);
  assert.equal((await page.next('state')).model, 'some-model');
  const { messages, hasOlder } = await page.next('messages');
  assert.deepEqual(messages.map(message => message.parts[0].text), ['Old question', 'Old answer']);
  assert.equal(hasOlder, false);
  assert.equal(runner.claude.processes.length, 0);
  page.prompt('Continue');
  const { options } = await runner.claude.waitForProcess(1);
  assert.deepEqual([options.resume, options.sessionId, options.model], [sessionId, undefined, undefined]);
});

test('a session that is open elsewhere is refused until it is closed there', async t => {
  const folders = createFolders(t);
  const sessionId = writeTranscript(folders, [savedPrompt('Question', 1), savedAnswer('m1', 'Answer', 2)]);
  const runner = await startRunner(t, { folders, openSessions: new Map([[sessionId, TERMINAL]]) });
  const page = await runner.connect(sessionId);
  await page.next('state', state => state.openElsewhere);
  const clientId = page.prompt('Hi');
  const refused = await page.next('error');
  assert.match(refused.message, /open in a terminal or VS Code/);
  assert.equal(refused.clientId, clientId);
  assert.equal(runner.claude.processes.length, 0);

  runner.openSessions.clear();
  await runner.sessions.updateOpenElsewhere();
  await page.next('state', state => !state.openElsewhere);
  page.prompt('Hi', clientId);
  const claude = await runner.claude.waitForProcess(1);

  // The list then also has the runner's own process
  await runner.sessions.updateOpenElsewhere();
  claude.emit(textAnswer('m2', 'Hello'));
  assert.equal((await page.next('state', state => state.state === 'working')).openElsewhere, false);
});

test('a session that was opened in a terminal during the idle minutes is left to the terminal', async t => {
  const { runner, id, claude, page } = await openSession(t);
  runner.openSessions.set(id, TERMINAL);
  const clientId = page.prompt('Hi');
  const refused = await page.next('error');
  assert.match(refused.message, /open in a terminal or VS Code/);
  assert.equal(refused.clientId, clientId);
  await waitUntil(() => runner.sessions.countRunning() === 0, 'the end of the process');
  assert.deepEqual([claude.prompts.length, page.received.findLast(event => event.type === 'state').openElsewhere], [1, true]);

  runner.openSessions.clear();
  await runner.sessions.updateOpenElsewhere();
  await page.next('state', state => !state.openElsewhere);
  page.prompt('Hi', clientId);
  await runner.claude.waitForProcess(2);
});

test('the regular check ends the idle process too, also when no page shows the session', async t => {
  const { runner, id, page } = await openSession(t);
  await runner.sessions.updateOpenElsewhere();
  assert.equal(runner.sessions.countRunning(), 1);
  await page.close();
  runner.openSessions.set(id, TERMINAL);
  await runner.sessions.updateOpenElsewhere();
  await waitUntil(() => runner.sessions.countRunning() === 0, 'the end of the process');
});

test('while Claude works here, a terminal with the same session does not stop it, but the page says it', async t => {
  const { runner, id, claude, page } = await openSession(t);
  page.prompt('Long work');
  await page.nextState('working');
  await waitUntil(() => claude.prompts.length === 2, 'the prompt');
  runner.openSessions.set(id, TERMINAL);
  await runner.sessions.updateOpenElsewhere();
  assert.equal((await page.next('state', state => state.openElsewhere)).state, 'working');

  // Also after the terminal was closed, this process does not know what was said there
  runner.openSessions.clear();
  await runner.sessions.updateOpenElsewhere();
  page.prompt('More');
  assert.match((await page.next('error')).message, /Wait until Claude is finished here/);
  assert.deepEqual([runner.sessions.countRunning(), claude.prompts.length], [1, 2]);

  claude.finish();
  await waitUntil(() => runner.sessions.countRunning() === 0, 'the end of the process');
  page.prompt('More');
  await runner.claude.waitForProcess(2);
});

test('prompts keep their order although each one is checked first', async t => {
  const { claude, page } = await openSession(t);
  for (const text of ['1', '2', '3']) page.prompt(text);
  await waitUntil(() => claude.prompts.length === 4, 'the prompts');
  assert.deepEqual(claude.prompts.map(prompt => prompt.message.content[0].text), ['Start', '1', '2', '3']);
});

test('does not start when Claude does not say which sessions are open', async t => {
  const folders = createFolders(t);
  const sessionId = writeTranscript(folders, [savedPrompt('Question', 1)]);
  const runner = await startRunner(t, { folders, listOpenSessions: async () => null });
  const page = await runner.connect(sessionId);
  page.prompt('Hi');
  assert.match((await page.next('error')).message, /did not say/);
  assert.equal(runner.claude.processes.length, 0);
});

test('a session without a transcript is refused', async t => {
  const runner = await startRunner(t);
  const page = await runner.connect(randomUUID());
  assert.match((await page.next('error')).message, /does not exist/);
  assert.deepEqual(await (await fetch(`${runner.url}/sessions`)).json(), []);
});

// ---------- when things go wrong ----------

test('a runner that was killed while Claude worked shows the session as interrupted', async t => {
  const { runner, id, page } = await openSession(t);
  page.prompt('Long work');
  await page.nextState('working');

  // The old runner is still there, but the file already has everything that a killed one leaves behind
  const restarted = await startRunner(t, { folders: runner.folders });
  const after = await restarted.connect(id);
  assert.equal((await after.next('state')).state, 'interrupted');
  after.prompt('Continue');
  await after.nextState('starting');
  await restarted.claude.waitForProcess(1);
  await after.nextState('working');
});

test('keeps the folders that a session was started with', async t => {
  const folders = createFolders(t);
  const extra = path.join(folders.desktop, 'extra');
  fs.mkdirSync(extra);
  const runner = await startRunner(t, { folders });
  const { body: { id } } = await runner.startSession({ additionalDirectories: [extra] });
  writeTranscript(folders, [savedPrompt('Start', 1)], { sessionId: id });
  const restarted = await startRunner(t, { folders });
  const page = await restarted.connect(id);
  page.prompt('Hi');
  const { options } = await restarted.claude.waitForProcess(1);
  assert.deepEqual([options.resume, options.additionalDirectories], [id, [extra]]);
});

test('prompts that still wait when the session is closed are given back', async t => {
  const { claude, page } = await openSession(t);
  const read = page.prompt('Long work');
  await waitUntil(() => claude.prompts.length === 2, 'the first prompt');
  const waiting = [page.prompt('Second'), page.prompt('Third')];
  await page.next('state', state => state.queued === 2);
  page.send({ type: 'close' });
  await page.nextState('idle');
  const errors = page.received.filter(event => event.type === 'error');
  assert.deepEqual(errors.map(event => event.clientId), waiting);
  assert.match(errors[0].message, /before it read your prompt/);
  assert.ok(!waiting.includes(read));
});

test('when Claude ends unexpectedly, prompts that it never read can be sent again', async t => {
  const { runner, claude, page } = await openSession(t);
  page.prompt('Long work');
  const clientId = page.prompt('Hi');
  await page.next('state', state => state.queued === 1);
  claude.crash();
  assert.match((await page.nextState('failed')).lastError, /ended unexpectedly/);
  page.prompt('Hi', clientId);
  const second = await runner.claude.waitForProcess(2);
  await waitUntil(() => second.prompts.length === 1, 'the prompt');
});

test('says in plain words that the login is missing, and starts again with the next prompt', async t => {
  const { runner, claude, page } = await openSession(t);
  page.prompt('Hi');
  await waitUntil(() => claude.prompts.length === 2, 'the prompt');
  claude.emit({ ...textAnswer('x', ''), message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in' }] }, error: 'authentication_failed' });
  claude.finish({ is_error: true, result: 'Not logged in' });
  assert.match((await page.nextState('failed')).lastError, /not logged in/);
  await waitUntil(() => runner.sessions.countRunning() === 0, 'the end of the process');
  page.prompt('Hi again');
  await runner.claude.waitForProcess(2);
  assert.equal((await page.nextState('working')).lastError, null);
});

test('never logs what the user and Claude write', async t => {
  const { runner, claude, page } = await openSession(t);
  page.prompt('TOPSECRET');
  claude.emit(textAnswer('m1', 'TOPSECRET'));
  claude.crash();
  await page.nextState('failed');
  assert.ok(runner.logged.length > 0);
  assert.doesNotMatch(runner.logged.join('\n'), /TOPSECRET/);
  assert.doesNotMatch(fs.readFileSync(path.join(runner.folders.cockpitDir, 'runner-sessions.json'), 'utf8'), /TOPSECRET/);
});

// ---------- subagents ----------

test('of a subagent the page sees only the tool row', async t => {
  const { claude, page } = await openSession(t);
  page.prompt('Delegate');
  claude.emit(
    toolUse('m1', 'agent-1', 'Agent', { description: 'Look around', prompt: 'x' }),
    { ...textAnswer('sub', 'Hidden'), parent_tool_use_id: 'agent-1' },
    toolResult('agent-1', [{ type: 'text', text: 'Report' }])
  );
  await page.next('message', ({ message }) => message.parts[0].result === 'Report');
  assert.equal(page.received.some(event => event.type === 'message' && event.message.id === 'sub'), false);
});
