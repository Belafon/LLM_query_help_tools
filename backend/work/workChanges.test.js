// Run: node --test backend/work/workChanges.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { createCockpit } = require('./testWorkspace');
const { watchWorkFiles } = require('./workChanges');

test('changed files are announced at most once per second, and only those that the pages show', async t => {
  const { cockpitDir, write } = createCockpit(t, { 'status/1001.jsonl': '' });
  const messages = [];
  const stop = watchWorkFiles({ cockpitDir, broadcast: message => messages.push(message) });
  t.after(stop);
  await wait(300);
  messages.length = 0;

  write('open-tasks.json', {});
  write('last-seen.json', {});
  write('tasks.json.lock', '');
  await wait(400);
  assert.deepEqual(messages, []);

  write('status/1001.jsonl', '{}\n');
  write('tasks.json', {});
  await wait(400);
  assert.deepEqual(messages, [{ type: 'work-changed', workspace: 'project' }]);
  write('priorities.json', {});
  write('session-links.json', {});
  await wait(300);
  assert.equal(messages.length, 1);
  await wait(800);
  assert.equal(messages.length, 2);
});

test('without the folder of the work pages nothing is watched', () => {
  assert.doesNotThrow(watchWorkFiles({ cockpitDir: 'C:/does/not/exist', broadcast: () => {} }));
});
