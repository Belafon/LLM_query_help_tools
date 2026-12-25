// Run: node --test backend/work/router.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const createWorkRouter = require('./router');
const { createFinishedTask, exists, only, write } = require('./cleanupTestRepos');
const { createCockpit, item, pullRequest, sources, startFakeDevops } = require('./testWorkspace');

const SESSION = 'session-1';
const openItems = [item(1001, 'Active'), item(1002), item(1003), item(1004)];
const joined = { 'priorities.json': { tasks: { 1002: { title: 'Two', priority: 5 } }, doneTogether: [[1003, 1004]] } };
const JOINED_PATH = '/project/tasks/1003%2B1004';

async function setUp(t, { files, load = async () => sources(openItems), loadQuery, devopsUrl, cockpit = createCockpit(t, files, devopsUrl), cleanupOptions } = {}) {
  const messages = [];
  const router = createWorkRouter({ cockpitDir: cockpit.cockpitDir, load, loadQuery, cleanupOptions, broadcast: message => messages.push(message) });
  const server = express().use(express.json()).use(router).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  t.mock.method(console, 'error', () => {});
  const send = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    return [response.status, await response.json()];
  };
  const get = async url => (await send('GET', url))[1];
  const firstTask = async () => (await get('/project/desktops')).desktops.flatMap(desktop => desktop.tasks)[0];
  return { ...cockpit, send, get, firstTask, messages };
}

const OK = [200, { ok: true }];

// ---------- loading ----------

test('both pages share one load, a refresh loads again, and local files need no load', async t => {
  let loads = 0;
  const { send, get, write } = await setUp(t, { load: async () => { loads += 1; return sources(openItems); } });
  const [[tasksStatus, tasks], [desktopsStatus, desktops]] = await Promise.all([send('GET', '/project/tasks'), send('GET', '/project/desktops')]);
  assert.deepEqual([tasksStatus, desktopsStatus, loads], [200, 200, 1]);
  assert.equal(tasks.groups.active[0].key, '1001');
  assert.deepEqual(desktops.desktops.map(desktop => desktop.tasks.length), [1, 0]);

  write('priorities.json', { tasks: { 1001: { title: 'A better title', priority: 9 } } });
  assert.equal((await get('/project/tasks')).groups.active[0].title, 'A better title');
  assert.equal(loads, 1);
  await get('/project/tasks?refresh=1');
  assert.equal(loads, 2);
});

test('after a failed refresh both pages show the older answer and the problem', async t => {
  let isBroken = false;
  const { get } = await setUp(t, { load: async () => {
    if (isBroken) throw new Error('DevOps is away');
    return sources(openItems);
  } });
  await get('/project/tasks');
  isBroken = true;
  const desktops = await get('/project/desktops?refresh=1');
  assert.deepEqual([desktops.problem, desktops.desktops.length], ['DevOps is away', 2]);
  assert.equal((await get('/project/tasks')).problem, 'DevOps is away');
});

test('without an older answer a failure is an error, and unknown workspaces and tasks do not exist', async t => {
  const { send } = await setUp(t, { load: async () => { throw new Error('DevOps is away'); } });
  assert.deepEqual(await send('GET', '/project/desktops'), [502, { error: 'DevOps is away' }]);
  assert.deepEqual(await send('GET', '/other/desktops'), [404, { error: 'This workspace does not exist' }]);
  assert.deepEqual(await send('GET', '/workspaces'), [200, { workspaces: [{ id: 'project', name: 'Project' }] }]);
  assert.equal((await send('GET', '/project/tasks/9999/status'))[0], 404);
  assert.equal((await send('PATCH', '/project/tasks/..%2Fx', { desktop: 1 }))[0], 404);
});

test('a load saves the open tasks and records what happened in DevOps', async t => {
  let pullRequests = [];
  const { get, read, firstTask } = await setUp(t, { load: async () => sources(openItems, { pullRequests }) });
  await get('/project/tasks');
  assert.deepEqual(read('open-tasks.json')[1002], { title: 'Task 1002', state: 'New' });
  pullRequests = [pullRequest(7, 'fix/1001')];
  await get('/project/tasks?refresh=1');
  await get('/project/tasks?refresh=1');
  const { history } = await get('/project/tasks/1001/status');
  assert.deepEqual(history.map(({ source, last }) => [source, last]), [['devops', 'PR 7 in Api was opened']]);
  assert.deepEqual([(await firstTask()).status, (await firstTask()).statusCount], [null, 1]);
});

// ---------- status ----------

test('the user can save a status for a task or a subtask', async t => {
  const { send, get, firstTask } = await setUp(t, { files: { 'tasks.json': { tasks: { 1001: { split: { subtasks: [{ id: 'a', title: 'Part' }] } } } } } });
  await get('/project/tasks');
  assert.deepEqual(await send('POST', '/project/tasks/1001/status', { subtask: null, now: 'Half is done', last: '', next: 'Rest', needsYou: '' }), OK);
  assert.deepEqual(await send('POST', '/project/tasks/1001/status', { subtask: 'a', now: 'Part is done' }), OK);
  const task = await firstTask();
  assert.deepEqual([task.status.now, task.status.subtaskTitle, task.status.lastSource, task.statusCount, task.isStatusMaybeOld], ['Part is done', 'Part', 'user', 2, false]);
  assert.equal(task.split.subtasks[0].status.now, 'Part is done');
  assert.equal((await get('/project/tasks')).groups.active[0].status.now, 'Part is done');
  assert.deepEqual((await get('/project/tasks/1001/status')).history.map(entry => [entry.source, entry.subtask, entry.subtaskTitle]), [['user', 'a', 'Part'], ['user', null, null]]);

  assert.deepEqual(await send('POST', '/project/tasks/1001/status', { next: 'x' }), [400, { error: '"now" is missing.' }]);
  assert.equal((await send('POST', '/project/tasks/1001/status', { now: 'x', subtask: 'b' }))[0], 400);
});

// ---------- own settings ----------

test('a task can be moved, split and linked, one change per request', async t => {
  const { send, get, read, firstTask } = await setUp(t);
  await get('/project/tasks');
  const patch = body => send('PATCH', '/project/tasks/1001', body);
  const saved = () => read('tasks.json').tasks[1001];

  assert.deepEqual(await patch({ desktop: 2 }), OK);
  assert.equal((await firstTask()).desktop.number, 2);
  await patch({ desktop: null });
  assert.equal((await firstTask()).desktop.number, 1);

  await patch({ notSplitReason: 'Small' });
  assert.equal((await firstTask()).notSplitReason, 'Small');
  await patch({ split: { reason: '', subtasks: [{ id: 'x1', title: 'One', branches: ['b'], sessions: [SESSION] }, { title: 'Two' }] } });
  assert.deepEqual(saved(), {
    split: { reason: '', subtasks: [{ id: 'x1', title: 'One', brief: '', branches: ['b'], sessions: [SESSION] }, { title: 'Two', brief: '', branches: [], sessions: [], id: '1' }] }
  });
  await patch({ linkSession: SESSION, subtask: '1' });
  assert.deepEqual(saved().split.subtasks.map(subtask => subtask.sessions), [[], [SESSION]]);
  await patch({ split: null });
  assert.deepEqual(saved(), { notSessions: [], sessions: [SESSION] }, 'the session still belongs to the task');
  await patch({ unlinkSession: SESSION });
  assert.deepEqual(saved(), { notSessions: [SESSION], sessions: [] });
});

test('a task can have a label of the user, and an empty text removes it', async t => {
  const { send, get, read, firstTask } = await setUp(t);
  await get('/project/tasks');
  const patch = body => send('PATCH', '/project/tasks/1001', body);
  const onMyWork = async () => (await get('/project/tasks')).groups.active[0].note;

  assert.equal(await onMyWork(), '');
  assert.deepEqual(await patch({ note: '  Ask Eva first\nthen test ' }), OK);
  assert.equal(await onMyWork(), 'Ask Eva first\nthen test');
  assert.equal((await firstTask()).note, 'Ask Eva first\nthen test');
  assert.deepEqual(await patch({ note: 'x'.repeat(301) }), [400, { error: '"note" has 301 characters, at most 300 are allowed.' }]);
  assert.equal((await patch({ note: 5 }))[0], 400);
  assert.deepEqual(await patch({ desktop: 2 }), OK);
  assert.equal(await onMyWork(), 'Ask Eva first\nthen test', 'another change keeps it');

  assert.deepEqual(await patch({ note: 'Later', noteColor: 'gray' }), OK);
  assert.deepEqual(await patch({ note: 'Much later' }), OK);
  assert.deepEqual([(await firstTask()).note, (await firstTask()).noteColor], ['Much later', 'gray']);
  assert.equal((await patch({ note: 'x', noteColor: 'url(x)' }))[0], 400);
  assert.equal((await patch({ noteColor: 'red' }))[0], 400);
  assert.deepEqual(await patch({ note: '' }), OK);
  assert.equal(await onMyWork(), '');
  assert.deepEqual(read('tasks.json').tasks[1001], { desktop: 2 });
});

test('links of a subtask that the page cannot show are sent to it, and stay when they are not sent back', async t => {
  const { send, get, read, firstTask } = await setUp(t);
  await get('/project/tasks');
  const split = subtasks => send('PATCH', '/project/tasks/1001', { split: { reason: 'r', subtasks } });
  const saved = () => read('tasks.json').tasks[1001].split.subtasks.map(({ id, branches, sessions }) => [id, branches, sessions]);
  await split([{ title: 'One', branches: ['not-pushed-yet'], sessions: ['not-found'] }, { title: 'Two' }]);
  const [shown] = (await firstTask()).split.subtasks;
  assert.deepEqual([shown.repoRows, shown.sessions, shown.savedBranches, shown.savedSessions], [[], [], ['not-pushed-yet'], ['not-found']]);

  await split([{ id: '1', title: 'New name' }, { id: '2', title: 'Two', branches: ['b'] }]);
  assert.deepEqual(saved(), [['1', ['not-pushed-yet'], ['not-found']], ['2', ['b'], []]]);
  await split([{ id: '1', title: 'New name', branches: [], sessions: [] }, { id: '2', title: 'Two' }]);
  assert.deepEqual(saved(), [['1', [], []], ['2', ['b'], []]]);
});

test('a split that was changed in the meantime is not overwritten', async t => {
  const { send, get, read, firstTask } = await setUp(t);
  await get('/project/tasks');
  const patch = body => send('PATCH', '/project/tasks/1001', body);
  const titles = () => read('tasks.json').tasks[1001].split.subtasks.map(({ title }) => title);
  const splitInto = title => ({ reason: 'r', subtasks: [{ title }] });
  assert.deepEqual(await patch({ split: splitInto('By Claude'), basedOn: null }), OK);
  const { version } = (await firstTask()).split;
  await patch({ split: splitInto('By Claude again') });
  for (const body of [{ split: splitInto('Mine'), basedOn: version }, { split: splitInto('Mine'), basedOn: null }, { split: null, basedOn: version }]) {
    const [status, { error }] = await patch(body);
    assert.equal(status, 409);
    assert.match(error, /^The subtasks were changed in the meantime\. Nothing was saved\./);
  }
  assert.deepEqual(titles(), ['By Claude again']);
  assert.deepEqual(await patch({ split: splitInto('Mine'), basedOn: (await firstTask()).split.version }), OK);
  assert.deepEqual(titles(), ['Mine']);
});

test('a subtask that takes the title of another one gets an id of its own', async t => {
  const { send, get, read } = await setUp(t);
  await get('/project/tasks');
  const split = subtasks => send('PATCH', '/project/tasks/1001', { split: { reason: 'r', subtasks } });
  const saved = () => read('tasks.json').tasks[1001].split.subtasks.map(({ id, title }) => [id, title]);
  await split([{ title: 'Tests' }, { title: 'Code' }]);
  assert.deepEqual(await split([{ id: '1', title: 'Unit tests' }, { title: 'Tests' }, { title: 'Code' }, { title: 'Code' }]), OK);
  assert.deepEqual(saved(), [['1', 'Unit tests'], ['3', 'Tests'], ['2', 'Code'], ['4', 'Code']]);
});

test('subtasks that were written by hand without ids can be used everywhere', async t => {
  const { send, get, read, firstTask } = await setUp(t, { files: { 'tasks.json': { tasks: { 1001: { split: { subtasks: [{ title: 'One' }, { title: 'Two' }] } } } } } });
  await get('/project/tasks');
  const patch = body => send('PATCH', '/project/tasks/1001', body);
  assert.deepEqual((await firstTask()).split.subtasks.map(({ id }) => id), ['1', '2']);
  assert.deepEqual(await send('POST', '/project/tasks/1001/status', { subtask: '2', now: 'Two is done' }), OK);
  assert.deepEqual(await patch({ linkSession: SESSION, subtask: '2' }), OK);
  assert.deepEqual(await patch({ split: { subtasks: [{ title: 'New' }, { id: '2', title: 'Second' }, { title: 'One' }] } }), OK);
  assert.deepEqual(read('tasks.json').tasks[1001].split.subtasks.map(({ id, title, sessions }) => [id, title, sessions]), [['3', 'New', []], ['2', 'Second', [SESSION]], ['1', 'One', []]]);
});

test('wrong changes are refused with a reason, and a damaged file is not overwritten', async t => {
  const { send, get, write, exists, folder } = await setUp(t);
  await get('/project/tasks');
  const wrong = [{}, { desktop: 1, notSplitReason: '' }, { desktop: 7 }, { split: { subtasks: [] } }, { split: { subtasks: [{ id: '1', title: 'a' }, { id: '1', title: 'b' }] } },
    { linkSession: '../x' }, { linkSession: SESSION, subtask: '5' }, { priority: 11, taskId: 1001 }, { priority: 5, taskId: 1002 }, { notSplitReason: 5 }];
  for (const body of wrong) {
    const [status, answer] = await send('PATCH', '/project/tasks/1001', body);
    assert.deepEqual([status, typeof answer.error], [400, 'string'], JSON.stringify(body));
  }
  assert.equal(exists('tasks.json'), false);

  write('tasks.json', '{ "tasks": { "10');
  write('open-tasks.json', { 1001: { title: 'x', state: 'Active' } });
  assert.equal((await send('PATCH', '/project/tasks/1001', { desktop: 1 }))[0], 500);
  assert.equal(require('node:fs').readFileSync(`${folder}/tasks.json`, 'utf8'), '{ "tasks": { "10');
});

test('a priority set by hand is marked, wins in a joined task and can be returned', async t => {
  const { send, get } = await setUp(t, { files: { 'priorities.json': { tasks: { 1003: { title: 'a', priority: 4 }, 1004: { title: 'b', priority: 6 } }, doneTogether: [[1003, 1004]] } } });
  await get('/project/tasks');
  const view = async () => {
    const { priority, rankedPriority, isPrioritySetByHand } = (await get('/project/tasks')).groups.notStarted.find(task => task.key === '1003+1004');
    return [priority, rankedPriority, isPrioritySetByHand];
  };
  assert.deepEqual(await view(), [6, 6, false]);
  assert.deepEqual(await send('PATCH', JOINED_PATH, { priority: 2, taskId: 1003 }), OK);
  assert.deepEqual(await view(), [2, 6, true]);
  await send('PATCH', JOINED_PATH, { priority: null, taskId: 1003 });
  assert.deepEqual(await view(), [6, 6, false]);
});

// ---------- the state in DevOps ----------

async function setUpState(t, options) {
  const devops = await startFakeDevops(t, { 1001: 'Active', 1002: 'New', 1003: 'New', 1004: 'New' }, options);
  const load = async () => sources([...devops.items.values()].map(({ id, state, rev }) => item(id, state, { rev })));
  const page = await setUp(t, { files: joined, load, devopsUrl: devops.url });
  await page.get('/project/tasks');
  return { devops, ...page };
}
const expected = [{ id: 1003, rev: 1 }, { id: 1004, rev: 1 }];

test('Set active changes all joined tasks, saves the desktop and loads again', async t => {
  const { send, get, read, readLines } = await setUpState(t);
  const before = await get('/project/tasks');
  assert.deepEqual(before.targetStates, ['Active', 'New', 'Waiting', 'Postponed', 'Resolved']);
  assert.deepEqual(before.groups.notStarted.find(task => task.key === '1003+1004').items.map(({ id, rev, state }) => ({ id, rev, state })), [
    { id: 1003, rev: 1, state: 'New' }, { id: 1004, rev: 1, state: 'New' }
  ]);

  assert.deepEqual(await send('POST', `${JOINED_PATH}/state`, { state: 'Active', desktop: 2, comment: '', expected }), OK);
  const { groups } = await get('/project/tasks');
  const task = groups.active.find(({ key }) => key === '1003+1004');
  assert.deepEqual([task.state, task.items[0].rev, task.desktop.number], ['Active', 2, 2]);
  assert.equal(read('tasks.json').tasks['1003+1004'].desktop, 2);
  assert.deepEqual(readLines('devops-changes.jsonl').map(({ id, from, to, who }) => [id, from, to, who]), [[1003, 'New', 'Active', 'Test User'], [1004, 'New', 'Active', 'Test User']]);
});

test('a partly failed change says what happened, and the next answer shows the two tasks apart', async t => {
  const { send, get, exists } = await setUpState(t, { beforeChange: ({ id }) => (id === 1004 ? { status: 400, body: { message: 'No' } } : null) });
  const [status, answer] = await send('POST', `${JOINED_PATH}/state`, { state: 'Active', desktop: 2, expected });
  assert.deepEqual([status, answer.changed, answer.notChanged], [409, [1003], [1004]]);
  assert.equal(exists('tasks.json'), false, 'the desktop is not saved');
  const { groups } = await get('/project/tasks');
  assert.deepEqual([groups.active.map(task => task.key), groups.notStarted.map(task => task.key)], [['1001', '1003'], ['1002', '1004']]);
});

test('wrong requests never reach DevOps', async t => {
  const { send, devops, write } = await setUpState(t);
  const change = body => send('POST', '/project/tasks/1002/state', { state: 'Active', expected: [{ id: 1002, rev: 1 }], ...body });
  for (const body of [{ state: 'Closed' }, { state: 'Waiting' }, { comment: 'x' }, { desktop: 9 }, { expected: [] }, { expected: [{ id: 1001, rev: 1 }] }, { state: 'Waiting', comment: 'x'.repeat(301) }]) {
    assert.equal((await change(body))[0], 400, JSON.stringify(body));
  }
  write('tasks.json', 'damaged');
  assert.equal((await change({ desktop: 1 }))[0], 500);
  assert.equal(devops.changes().length, 0);
});

// ---------- Rank now ----------

const answerFor = question => ({ tasks: JSON.parse(question).toRank.map(({ id }) => ({
  id, priority: id === 1004 ? 99 : 7, effort: 'S', title: `Ranked ${id}`, brief: 'Brief.', reason: 'Reason.', repos: [], related: []
})) });

async function waitUntilRanked(get) {
  for (;;) {
    const state = await get('/project/rank');
    if (!state.isRunning) return state;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('Rank now ranks what has no ranking, tells the progress and names wrong answers', async t => {
  const calls = [];
  async function* query({ prompt, options }) {
    calls.push(options);
    yield { type: 'system' };
    // The second click must come while the first ranking still runs
    await new Promise(resolve => { setTimeout(resolve, 100); });
    yield { type: 'result', subtype: 'success', structured_output: answerFor(prompt) };
  }
  let sdkLoads = 0;
  const { send, get, read, messages } = await setUp(t, { files: joined, loadQuery: async () => { sdkLoads += 1; return query; } });
  assert.deepEqual((await get('/project/tasks')).ranking, { toRank: 3 });
  assert.deepEqual([sdkLoads, (await get('/project/rank')).isRunning], [0, false]);

  const [[status, first], [, second]] = await Promise.all([send('POST', '/project/rank'), send('POST', '/project/rank')]);
  assert.deepEqual([status, first.startedAt === second.startedAt], [200, true]);
  const state = await waitUntilRanked(get);
  assert.deepEqual([state.done, state.total, calls.length, sdkLoads], [3, 3, 1, 1]);
  assert.match(state.problem, /could not be used, so they were not saved: #1004\.$/);
  assert.ok(state.finishedAt);

  const { tasks, rankedAt } = read('priorities.json');
  assert.deepEqual([tasks[1001].title, tasks[1002].title, tasks[1004], typeof rankedAt], ['Ranked 1001', 'Two', undefined, 'string']);
  assert.deepEqual((await get('/project/tasks')).ranking, { toRank: 1 });
  assert.deepEqual(messages[0], { type: 'work-rank-progress', workspace: 'project', isRunning: true, done: 0, total: 0, problem: null });
  assert.equal(messages.at(-1).isRunning, false);

  const { tools, settingSources, skills, mcpServers, strictMcpConfig, persistSession, env } = calls[0];
  assert.deepEqual([tools, settingSources, skills, mcpServers, strictMcpConfig, persistSession], [[], [], [], {}, true, false]);
  assert.deepEqual([env.TASK_STATUS_OFF, Object.keys(env).filter(name => /ANTHROPIC|CLAUDE|WORK_TEST_TOKEN/i.test(name))], ['1', []]);
});

test('a failed ranking says why, and with nothing to rank the SDK is not loaded', async t => {
  async function* query() { yield { type: 'result', subtype: 'success', is_error: true, result: 'You have reached your limit' }; }
  const failing = await setUp(t, { loadQuery: async () => query });
  await failing.send('POST', '/project/rank');
  assert.deepEqual(await waitUntilRanked(failing.get).then(({ done, problem }) => [done, problem]), [0, 'The ranking stopped: You have reached your limit']);

  const ranked = { 'priorities.json': { tasks: Object.fromEntries(openItems.map(({ id }) => [id, { title: 'x', priority: 5 }])) } };
  const done = await setUp(t, { files: ranked, loadQuery: async () => assert.fail('not needed') });
  await done.send('POST', '/project/rank');
  assert.deepEqual(await waitUntilRanked(done.get).then(({ total, problem }) => [total, problem]), [0, null]);
});

// ---------- cleaning up ----------

test('the clean-up deletes what was chosen and confirmed, and then the pages load again', async t => {
  const { world, copy } = createFinishedTask(t);
  write(`${copy}/extra.txt`);
  let loads = 0;
  const { send, get } = await setUp(t, {
    cockpit: { cockpitDir: `${world.root}/cockpit` }, cleanupOptions: world.cleanupOptions, load: async () => { loads += 1; return sources([]); }
  });
  const url = '/project/tasks/4001/cleanup';
  const { id } = only((await get(url)).items, 'copy');

  const [status, { items }] = await send('POST', url, { ids: [id] });
  assert.deepEqual([status, items[0].result, items[0].reason], [200, 'skipped', 'Not confirmed: 1 file not in git: extra.txt']);
  assert.ok(exists(`${copy}/extra.txt`));
  assert.deepEqual((await send('POST', url, { ids: [id], confirmLoss: [id] }))[1].items.map(item => item.result), ['deleted']);
  assert.equal(exists(copy), false);
  const loadsBefore = loads;
  await get('/project/tasks');
  assert.equal(loads, loadsBefore + 1);

  assert.deepEqual(await send('POST', url, {}), [400, { error: 'Choose what to delete' }]);
  assert.equal((await send('POST', '/other/tasks/4001/cleanup', { ids: [id] }))[0], 404);
});
