// Run: node --test backend/work/statusView.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { describeStatuses, toHistoryView } = require('./statusView');

const at = minute => new Date(Date.UTC(2026, 0, 1, 10, minute)).toISOString();
const report = (minute, now, more = {}) => ({ at: at(minute), sessionId: 's', subtask: null, source: 'claude', now, last: 'Tests passed', next: 'n', ...more });
const event = (minute, last) => ({ at: at(minute), subtask: null, source: 'devops', last });
const describe = (history, more = {}) => describeStatuses({ history, subtasks: [], sessions: [], lastReports: new Map(), ...more });

test('a newer event in DevOps replaces only the last line', () => {
  const { task } = describe([event(1, 'Old'), report(2, 'Coded', { step: '6 of 10' }), event(3, 'Eva approved PR 7 in Api')]);
  assert.deepEqual(task, {
    status: {
      subtask: null, subtaskTitle: null, at: at(2), now: 'Coded', last: 'Eva approved PR 7 in Api', lastAt: at(3), lastSource: 'devops', next: 'n', needsYou: '', step: '6 of 10', sessionId: 's'
    },
    lastEvent: null, openNeeds: [], isStatusMaybeOld: false, statusCount: 3
  });
  assert.equal(describe([event(1, 'Old'), report(2, 'Coded')]).task.status.last, 'Tests passed');
  assert.deepEqual(describe([event(1, 'Old'), event(2, 'PR 7 in Api was merged')]).task, {
    status: null, lastEvent: { text: 'PR 7 in Api was merged', at: at(2) }, openNeeds: [], isStatusMaybeOld: false, statusCount: 2
  });
});

test('the task shows the newest status, its own or of a subtask', () => {
  const subtasks = [{ id: '1', title: 'One' }, { title: 'Two' }];
  const history = [report(1, 'First part', { subtask: '1' }), report(2, 'Second part', { subtask: '2' })];
  const { task, subtasks: parts } = describe(history, { subtasks });
  assert.deepEqual([task.status.now, task.status.subtask, task.status.subtaskTitle], ['Second part', '2', 'Two']);
  assert.deepEqual([parts.get('1').status.now, parts.get('1').statusCount], ['First part', 1]);
  assert.equal(describe([report(0, 'Whole'), ...history], { subtasks }).task.status.now, 'Second part');
  assert.equal(describe([...history, report(3, 'Whole')], { subtasks }).task.status.now, 'Whole');
  const { status } = describe([...history, report(3, 'Deleted part', { subtask: '9' })], { subtasks }).task;
  assert.deepEqual([status.now, status.subtask, status.subtaskTitle], ['Deleted part', '9', null]);
});

test('what the task and each existing subtask still need is listed, newest first', () => {
  const { task, subtasks } = describe([
    report(1, 'n', { needsYou: 'Old wish' }),
    report(2, 'n', { needsYou: 'Choose a colour' }),
    report(3, 'n', { subtask: '1', needsYou: 'Publish the PR' }),
    report(4, 'n', { subtask: '2', needsYou: 'Answer Eva' }),
    report(5, 'n', { subtask: '2' }),
    report(6, 'n', { subtask: '9', needsYou: 'Of a deleted subtask' })
  ], { subtasks: [{ id: '1', title: 'One' }, { id: '2', title: 'Two' }] });
  assert.deepEqual(task.openNeeds, [
    { subtask: '1', subtaskTitle: 'One', text: 'Publish the PR', at: at(3), askedIn: null },
    { subtask: null, subtaskTitle: null, text: 'Choose a colour', at: at(2), askedIn: null }
  ]);
  assert.deepEqual([...subtasks.values()].map(({ openNeeds }) => openNeeds.map(({ text }) => text)), [['Publish the PR'], []]);
});

test('a need names the session that asks, when it is one of the task\'s sessions', () => {
  const sessions = [{ id: 'asks', title: 'Fix the lamp', cwd: 'C:/Demo/App', lastWorkAt: null }, { id: 'other', title: 'Other', cwd: 'C:/Demo/App' }];
  const { task, subtasks } = describe([
    report(1, 'n', { subtask: '1', needsYou: 'Answer 2 questions', askedIn: 'asks' }),
    report(2, 'n', { needsYou: 'Choose', askedIn: 'unknown' })
  ], { subtasks: [{ id: '1', title: 'One', sessions: ['other'] }], sessions });
  const asking = { id: 'asks', title: 'Fix the lamp', cwd: 'C:/Demo/App' };
  assert.deepEqual(task.openNeeds.map(({ askedIn }) => askedIn), [null, asking]);
  // A subtask finds a session of the whole task, too
  assert.deepEqual(subtasks.get('1').openNeeds[0].askedIn, asking);
});

test('the age is measured against the status that is shown', () => {
  const { task } = describe([report(1, 'Whole'), report(30, 'Part', { subtask: '1' })], {
    subtasks: [{ id: '1', title: 'One' }], sessions: [{ id: 'other', lastWorkAt: at(33) }]
  });
  assert.deepEqual([task.status.now, task.isStatusMaybeOld], ['Part', false]);
});

test('a status may be old when a session worked more than 5 minutes after its last report for any task', () => {
  const isOld = (workAt, reportedAt) => describe([report(10, 'n')], {
    sessions: [{ id: 's', lastWorkAt: workAt && at(workAt) }], lastReports: new Map(reportedAt ? [['s', at(reportedAt)]] : [])
  }).task.isStatusMaybeOld;
  assert.deepEqual([isOld(null), isOld(14), isOld(16), isOld(30, 28), isOld(40, 28)], [false, false, true, false, true]);
});

test('the history is newest first with all fields, and each entry says its subtask', () => {
  assert.deepEqual(toHistoryView([report(1, 'Old', { subtask: '1' }), report(1, 'Older', { subtask: '9' }), event(2, 'Merged')], [{ title: 'One' }]), [
    { at: at(2), source: 'devops', subtask: null, subtaskTitle: null, now: '', last: 'Merged', next: '', needsYou: '', step: '' },
    { at: at(1), source: 'claude', subtask: '9', subtaskTitle: null, now: 'Older', last: 'Tests passed', next: 'n', needsYou: '', step: '' },
    { at: at(1), source: 'claude', subtask: '1', subtaskTitle: 'One', now: 'Old', last: 'Tests passed', next: 'n', needsYou: '', step: '' }
  ]);
});
