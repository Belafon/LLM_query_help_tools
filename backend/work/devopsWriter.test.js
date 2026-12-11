// Run: node --test backend/work/devopsWriter.test.js   Only against a fake server, never against the real DevOps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { config, startFakeDevops } = require('./testWorkspace');
const { setState } = require('./devopsWriter');

async function setUp(t, states, options) {
  const devops = await startFakeDevops(t, states, options);
  const logged = [];
  const change = more => setState({ ...config.devops, url: devops.url, timeoutMs: 300 }, {
    items: Object.keys(states).map(id => ({ id: Number(id), rev: 1 })), state: 'Active', onChanged: entry => logged.push(entry), ...more
  }).then(() => null, error => ({ message: error.message, status: error.status, changed: error.changed, notChanged: error.notChanged }));
  const stateOf = id => devops.items.get(id).state;
  return { devops, logged, change, stateOf };
}

test('a joined task is changed item by item, with a check of the revision and only the state', async t => {
  const { devops, logged, change } = await setUp(t, { 1001: 'New', 1002: 'New' });
  assert.equal(await change(), null);
  assert.deepEqual(devops.changes().map(({ path: url, type, body }) => [url, type, body]), [1001, 1002].map(id => [
    `/Org/_apis/wit/workitems/${id}`, 'application/json-patch+json',
    [{ op: 'test', path: '/rev', value: 1 }, { op: 'add', path: '/fields/System.State', value: 'Active' }]
  ]));
  assert.deepEqual(logged, [1001, 1002].map(id => ({ id, from: 'New', to: 'Active', who: 'Test User' })));
});

test('only Waiting writes a comment, and it is plain text', async t => {
  const { devops, change } = await setUp(t, { 1001: 'New' });
  await change({ state: 'Waiting', comment: 'Waits for <b>Eva</b> & Jan' });
  assert.equal(devops.items.get(1001).history, 'Waits for &lt;b&gt;Eva&lt;/b&gt; &amp; Jan');
  await change({ items: [{ id: 1001, rev: 2 }], state: 'Active', comment: 'ignored' });
  assert.equal(devops.changes()[1].body.length, 2);
});

test('a changed revision of one task stops everything before the first write', async t => {
  const { devops, change } = await setUp(t, { 1001: 'New', 1002: 'New' });
  const failure = await change({ items: [{ id: 1001, rev: 1 }, { id: 1002, rev: 7 }] });
  assert.match(failure.message, /^Somebody changed this task in the meantime\. It was loaded again/);
  assert.deepEqual([failure.status, failure.changed, failure.notChanged, devops.changes().length], [409, [], [1001, 1002], 0]);
});

test('a change between the check and the write is refused by DevOps', async t => {
  const { change, stateOf } = await setUp(t, { 1001: 'New' }, { beforeChange: item => { item.rev += 1; return null; } });
  assert.deepEqual(await change().then(({ status, notChanged }) => [status, notChanged]), [409, [1001]]);
  assert.equal(stateOf(1001), 'New');
});

test('when a later task fails, the answer says exactly which were changed, and nothing is undone', async t => {
  const refuse = item => (item.id === 1002 ? { status: 400, body: { message: 'The state is not allowed' } } : null);
  const { logged, change, stateOf } = await setUp(t, { 1001: 'New', 1002: 'New', 1003: 'New' }, { beforeChange: refuse });
  assert.deepEqual(await change(), {
    message: 'Changed: #1001. Not changed: #1002, #1003. DevOps answered with an error (HTTP 400): The state is not allowed',
    status: 409, changed: [1001], notChanged: [1002, 1003]
  });
  assert.deepEqual([stateOf(1001), stateOf(1002), stateOf(1003), logged.length], ['Active', 'New', 'New', 1]);
});

test('a single refused change is not a conflict', async t => {
  const { change } = await setUp(t, { 1001: 'New' }, { beforeChange: () => ({ status: 400, body: { message: 'No' } }) });
  assert.deepEqual(await change().then(({ status, changed }) => [status, changed]), [502, []]);
});

test('without an answer the task is read again to find out whether it was changed', async t => {
  const changeAndBreak = (item, res) => { Object.assign(item, { state: 'Active', rev: 2 }); res.destroy(); return {}; };
  const done = await setUp(t, { 1001: 'New' }, { beforeChange: changeAndBreak });
  assert.equal(await done.change(), null);
  assert.equal(done.logged.length, 1);

  const broken = await setUp(t, { 1001: 'New' }, { beforeChange: (item, res) => { res.destroy(); return {}; } });
  assert.deepEqual(await broken.change().then(({ status, notChanged }) => [status, notChanged]), [502, [1001]]);

  const lost = await setUp(t, { 1001: 'New', 1002: 'New' }, {
    beforeChange: (item, res) => { lost.devops.items.delete(item.id); res.destroy(); return {}; }
  });
  const failure = await lost.change();
  assert.match(failure.message, /^Not changed: #1002\. DevOps did not confirm the change, so it is not known whether #1001 was changed/);
  assert.deepEqual(failure.notChanged, [1002]);
});

test('after a 5xx the task is read again too, and a change that was done is logged', async t => {
  const timeout = { status: 504, body: { message: 'Gateway timeout' } };
  const done = await setUp(t, { 1001: 'New' }, { beforeChange: item => { Object.assign(item, { state: 'Active', rev: 2 }); return timeout; } });
  assert.equal(await done.change(), null);
  assert.deepEqual(done.logged, [{ id: 1001, from: 'New', to: 'Active', who: 'Test User' }]);

  const notDone = await setUp(t, { 1001: 'New' }, { beforeChange: () => timeout });
  const failure = await notDone.change();
  assert.deepEqual([failure.status, failure.notChanged, notDone.logged], [502, [1001], []]);
  assert.match(failure.message, /HTTP 504/);
});

test('a comment for a task that is already Waiting is refused, because it would be lost', async t => {
  const { devops, logged, change } = await setUp(t, { 1001: 'Active', 1002: 'Waiting' });
  assert.deepEqual(await change({ state: 'Waiting', comment: 'Waits for Eva' }), {
    message: '#1002 is already Waiting in DevOps, so your comment was not saved.', status: 409, changed: [], notChanged: [1001, 1002]
  });
  assert.deepEqual([devops.changes().length, logged.length], [0, 0]);
});

test('a task that already has the state is left alone', async t => {
  const { devops, change } = await setUp(t, { 1001: 'Active', 1002: 'New' });
  assert.equal(await change(), null);
  assert.deepEqual(devops.changes().map(({ path: url }) => url.split('/').pop()), ['1002']);
});

test('no other file can write to DevOps', () => {
  const files = fs.readdirSync(__dirname).filter(name => name.endsWith('.js') && !name.endsWith('.test.js') && name !== 'testWorkspace.js');
  const filesWith = text => files.filter(name => fs.readFileSync(path.join(__dirname, name), 'utf8').includes(text));
  assert.deepEqual(filesWith("require('./devopsRequest')"), ['devopsClient.js', 'devopsWriter.js']);
  assert.deepEqual(filesWith("'PATCH'"), ['devopsWriter.js']);
  // sessionStart.js sends to the runner on this PC
  assert.deepEqual(filesWith("method: 'POST'"), ['devopsClient.js', 'sessionStart.js']);
  assert.deepEqual(filesWith('/_apis/'), ['devopsRequest.js']);
});
