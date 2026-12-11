// Run: node --test backend/work/sessionLinks.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { linkSessions, findLeadingNumbers } = require('./sessionLinks');

const openIds = [1001, 1002, 1003, 1004, 1005, 1010];
const tasks = [['1001'], ['1002'], ['1003', '1004'], ['1005']].map(ids => ({ key: ids.join('+'), items: ids.map(id => ({ id: Number(id) })) }));

function session(id, { mentions = {}, ...rest } = {}) {
  return {
    id, titleNumbers: [], firstPromptNumbers: [], worktrees: [], createdBranches: [], lastActivityAt: '2026-01-01T00:00:00Z',
    textCount: 200,
    numberCounts: new Map(Object.entries(mentions).map(([number, count]) => [Number(number), count])), ...rest
  };
}

function link(sessions, taskSettings) {
  const links = linkSessions({ tasks, sessions, taskSettings, openIds });
  return Object.fromEntries([...links].filter(([, found]) => found.length).map(([key, found]) => [key, found.map(entry => [entry.session.id, entry.linkedBecause])]));
}

test('a number in the title or in the first prompt links the session', () => {
  assert.deepEqual(link([session('a', { titleNumbers: [1001] })]), { 1001: [['a', 'The title of the session names #1001']] });
  assert.deepEqual(link([session('a', { firstPromptNumbers: [1004], mentions: { 1004: 1 } })]), { '1003+1004': [['a', 'The first prompt of the session names #1004']] });
});

test('a text that names more than 3 tasks links none of them', () => {
  assert.deepEqual(Object.keys(link([session('a', { titleNumbers: [1001, 1002, 1005] })])), ['1001', '1002', '1005']);
  assert.deepEqual(link([session('a', { titleNumbers: [1001, 1002, 1003, 1005] })]), {});
  // PR numbers, years and ports are outside the range of the open tasks
  assert.deepEqual(Object.keys(link([session('a', { titleNumbers: [1001, 2026, 877, 8080, 3000] })])), ['1001']);
});

test('a task that the first prompt names, but the session hardly mentions, is not linked', () => {
  const mentions = { 1001: 2, 1002: 40 };
  assert.deepEqual(Object.keys(link([session('a', { firstPromptNumbers: [1001, 1002], mentions })])), ['1002']);
});

test('a created branch or repo copy links the session, also when another task is mentioned more', () => {
  const mentions = { 1010: 300, 1001: 30 };
  assert.deepEqual(link([session('a', { mentions, createdBranches: ['feature/#1001-x'] })]), { 1001: [['a', 'The session created the branch feature/#1001-x']] });
  assert.deepEqual(link([session('a', { worktrees: [{ folder: '$W', branch: 'fix/1002' }] })]), { 1002: [['a', 'The session created the branch fix/1002']] });
  assert.deepEqual(link([session('a', { worktrees: [{ folder: 'H:/wt/1005-api', branch: null }] })]), { 1005: [['a', 'The session created the repo copy H:/wt/1005-api']] });
});

test('a few leading tasks are linked, a session through many tasks is not', () => {
  assert.deepEqual(link([session('a', { mentions: { 1001: 80, 1002: 60, 1005: 20, 2026: 500 } })]), {
    1001: [['a', 'The session mentions #1001 much more often than other tasks']],
    1002: [['a', 'The session mentions #1002 much more often than other tasks']]
  });
  assert.deepEqual(link([session('a', { mentions: { 1001: 11, 1002: 11, 1003: 10, 1004: 10, 1005: 10 } })]), {});
  assert.deepEqual(findLeadingNumbers({ textCount: 9, numberCounts: new Map([[1001, 9]]) }, () => true), []);
  assert.deepEqual(findLeadingNumbers({ textCount: 0, numberCounts: new Map() }, () => true), []);
});

test('a task met on the way in a long session about something else is not linked', () => {
  const numberCounts = new Map([[1001, 12], [1002, 5]]);
  assert.deepEqual(findLeadingNumbers({ textCount: 40, numberCounts }, () => true), [1001]);
  assert.deepEqual(findLeadingNumbers({ textCount: 170, numberCounts }, () => true), []);
});

test('links made by hand win, and refused sessions are left out', () => {
  const sessions = [session('a', { titleNumbers: [1001] }), session('b'), session('c')];
  const taskSettings = { 1001: { notSessions: ['a'], sessions: ['b'], split: { subtasks: [{ sessions: ['c'] }, null] } }, 1002: { sessions: 'wrong' } };
  const byHand = 'You linked this session to the task by hand';
  assert.deepEqual(link(sessions, taskSettings), { 1001: [['b', byHand], ['c', byHand]] });
});

test('the newest session comes first', () => {
  const sessions = ['02', '04', '03'].map(day => session(day, { titleNumbers: [1001], lastActivityAt: `2026-01-${day}T00:00:00Z` }));
  assert.deepEqual(link(sessions)[1001].map(([id]) => id), ['04', '03', '02']);
});
