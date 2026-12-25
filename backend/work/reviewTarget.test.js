// Run: node --test backend/work/reviewTarget.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { findReviewTarget } = require('./reviewTarget');

const desktops = [{ number: 1, folder: 'C:/desk1' }, { number: 2, folder: 'C:/desk2' }];

const session = (id, lastActivityAt, { title = `Session ${id}`, createdBranches = [], cwd = 'C:/desk2', isOpen = false } = {}) => ({
  id, title, cwd, isOpen, isWorking: false, lastActivityAt, titleNumbers: [4446], firstPromptNumbers: [],
  numberCounts: new Map(), textCount: 0, worktrees: [], createdBranches
});

const task = (key, pullRequests = [], extra = {}) => ({
  key, title: `Task ${key}`, items: key.split('+').map(id => ({ id: Number(id) })), pullRequests, ...extra
});

function context(sessions, groups) {
  return {
    pages: { tasks: { groups: { active: [], notStarted: [], waiting: [], parked: [], ...groups } } },
    sources: { sessionAnswer: { sessions }, openItems: [{ id: 4440 }, { id: 4446 }, { id: 4450 }] },
    taskSettings: {}, reportedLinks: {}, desktops
  };
}

const PR = { id: 2954, repo: 'Api', branch: 'fix/4446-end-sessions' };

test('finds the task through its PR and puts the session that made the PR branch first', () => {
  const sessions = [
    { ...session('older-with-branch', '2026-12-10T10:00:00Z', { createdBranches: ['fix/4446-end-sessions'] }), tokens: 150000, cacheWarmUntil: '2026-12-10T10:05:00Z' },
    session('newest', '2026-12-14T10:00:00Z', { cwd: 'C:/elsewhere' })
  ];
  const target = findReviewTarget(context(sessions, { waiting: [task('4446', [PR], { desktop: { number: 2 } })] }), { pullRequestId: 2954, taskIds: [] });

  assert.deepEqual(target.task, { key: '4446', title: 'Task 4446', desktop: 2 });
  assert.deepEqual(target.pullRequest, PR);
  assert.deepEqual(target.sessions.map(({ id, worksOnBranch, desktopNumber }) => [id, worksOnBranch, desktopNumber]),
    [['older-with-branch', true, 2], ['newest', false, null]]);
  assert.deepEqual(target.sessions.map(({ tokens, cacheWarmUntil }) => [tokens, cacheWarmUntil]), [[150000, '2026-12-10T10:05:00Z'], [0, null]]);
});

test('a session with a detached copy, which has no branch, is still a choice', () => {
  const detached = { ...session('reader', '2026-12-14T10:00:00Z'), worktrees: [{ folder: 'H:/wt/read', branch: null }] };
  const target = findReviewTarget(context([detached], { waiting: [task('4446', [PR])] }), { pullRequestId: 2954, taskIds: [] });
  assert.deepEqual(target.sessions.map(({ id, worksOnBranch }) => [id, worksOnBranch]), [['reader', false]]);
});

test('without the PR on any task, the task numbers of the report are used', () => {
  const target = findReviewTarget(context([], { active: [task('4440+4446', [], { suggestedDesktop: { number: 1 } })] }), { pullRequestId: 2954, taskIds: [4446] });
  assert.equal(target.task.key, '4440+4446');
  assert.equal(target.task.desktop, 1);
  assert.equal(target.pullRequest, null);
  assert.deepEqual(target.sessions, []);
});

test('a PR of no open task and no matching number gives null', () => {
  assert.equal(findReviewTarget(context([], { active: [task('4450')] }), { pullRequestId: 2954, taskIds: [4446] }), null);
});
