// Run: node --test backend/work/workspaceFiles.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readPriorities, readTaskSettings } = require('./workspaceFiles');

test('a missing priorities file is normal, a damaged one is reported', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'priorities-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'project'));
  assert.deepEqual(await readPriorities(root, 'project'), { priorities: {}, problem: null });

  fs.writeFileSync(path.join(root, 'project', 'priorities.json'), '{ "tasks": { "1001": { "prio');
  const damaged = await readPriorities(root, 'project');
  assert.deepEqual(damaged.priorities, {});
  assert.match(damaged.problem, /priorities\.json is damaged/);
});

test('a missing tasks file is normal, a damaged one is reported, and wrong entries are ignored', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'project'));
  const filePath = path.join(root, 'project', 'tasks.json');
  assert.deepEqual(await readTaskSettings(root, 'project'), { taskSettings: {}, problem: null });

  fs.writeFileSync(filePath, JSON.stringify({ tasks: { 1001: { desktop: 2 }, 1002: null, 1003: 'wrong' } }));
  assert.deepEqual(await readTaskSettings(root, 'project'), { taskSettings: { 1001: { desktop: 2 } }, problem: null });

  for (const content of ['{ "tasks": { "10', 'null', '5']) {
    fs.writeFileSync(filePath, content);
    const damaged = await readTaskSettings(root, 'project');
    assert.deepEqual(damaged.taskSettings, {});
    assert.match(damaged.problem, /tasks\.json is damaged/);
  }
});
