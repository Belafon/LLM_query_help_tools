// Run: node --test backend/work/devopsEvents.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { findDevopsEvents } = require('./devopsEvents');
const { ME, pullRequest } = require('./testWorkspace');

const NOW = '2026-01-02T10:00:00.000Z';
const reviewer = (name, vote, more = {}) => ({ id: name, displayName: `${name} Surname`, vote, ...more });
const build = (result, hour, definition = 1) => ({ sourceBranch: 'refs/pull/7/merge', result, finishTime: `2026-01-02T0${hour}:00:00.1234567Z`, definition: { id: definition } });

function find({ lastSeen = { pullRequests: {} }, open = [], gone = [], builds = [] }) {
  return findDevopsEvents({
    lastSeen, pullRequests: open, gonePullRequests: gone, builds, userId: ME, now: NOW, repoNameOf: () => 'Api',
    taskKeyOf: ({ sourceRefName }) => (sourceRefName.match(/\d{4}/) || [null])[0]
  });
}

// What happens between two loads
function changesBetween(before, after) {
  const { nextSeen } = find(before);
  return find({ ...after, lastSeen: nextSeen }).events.map(({ task, last }) => `${task}: ${last}`);
}
const pr = more => pullRequest(7, 'fix/1001', more);

test('the first run reports nothing, later a new PR is an event at its real time', () => {
  assert.deepEqual(find({ lastSeen: null, open: [pr()] }).events, []);
  assert.deepEqual(find({ open: [pr({ isDraft: true })] }).events, [{ task: '1001', at: '2026-01-01T08:00:00.123Z', last: 'PR 7 in Api was opened as a draft' }]);
});

test('publishing and votes of other people are events, and nothing is reported twice', () => {
  const before = { open: [pr({ isDraft: true, reviewers: [reviewer('Eva', 0), reviewer('Jan', 5)] })] };
  const after = { open: [pr({ reviewers: [reviewer('Eva', 10), reviewer('Jan', 10), reviewer('Petr', -10), reviewer('Ota', -5), reviewer(ME, 10), reviewer('Team', 10, { isContainer: true })] })] };
  assert.deepEqual(changesBetween(before, after), ['1001: PR 7 in Api was published', '1001: Eva approved PR 7 in Api', '1001: Petr rejected PR 7 in Api']);
  assert.deepEqual(changesBetween(after, after), []);
});

test('only the newest build of each kind counts, and unknown builds change nothing', () => {
  const good = { open: [pr()], builds: [build('succeeded', 3), build('failed', 2)] };
  const bad = { open: [pr()], builds: [build('canceled', 6), build('failed', 5), build('succeeded', 3), build('succeeded', 4, 2)] };
  assert.deepEqual(changesBetween(good, bad), ['1001: The build of PR 7 in Api failed']);
  assert.deepEqual(changesBetween(bad, good), ['1001: The build of PR 7 in Api works again']);
  assert.deepEqual(changesBetween(bad, { open: [pr()] }), []);
});

test('a PR that is gone was merged or abandoned, and is looked up again when that is not known', () => {
  const before = { open: [pr()] };
  const gone = status => ({ gone: [{ pullRequestId: 7, status, closedDate: '2026-01-02T09:00:00Z' }] });
  assert.deepEqual(changesBetween(before, gone('completed')), ['1001: PR 7 in Api was merged']);
  assert.deepEqual(changesBetween(before, gone('abandoned')), ['1001: PR 7 in Api was abandoned']);
  const { nextSeen } = find(before);
  assert.deepEqual(find({ lastSeen: nextSeen }), { events: [], nextSeen });
});

test('a PR without a task is remembered but not reported', () => {
  const { events, nextSeen } = find({ open: [pullRequest(8, 'no-number')] });
  assert.deepEqual([events, Object.keys(nextSeen.pullRequests)], [[], ['8']]);
});
