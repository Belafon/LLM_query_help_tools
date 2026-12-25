// Run: node --test backend/work/taskKeys.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { joinItems, settingsOf, sharesNumber } = require('./taskKeys');

const join = (ids, doneTogether, groups = {}) =>
  joinItems(ids.map(id => ({ id })), doneTogether, ({ id }) => groups[id] || 'active').map(items => items.map(({ id }) => id));

test('tasks are joined only when all are known, in the same group and not joined already', () => {
  assert.deepEqual(join([1, 2, 3], [[3, 1]]), [[3, 1], [2]]);
  assert.deepEqual(join([1, 2], [[2, 1]], { 1: 'waiting' }), [[1], [2]]);
  assert.deepEqual(join([1, 2, 3], [[1, 2], [2, 3], [1, 9], 'wrong']), [[1, 2], [3]]);
  assert.deepEqual(join([1], undefined), [[1]]);
});

test('keys share a number only when a whole number is the same', () => {
  assert.equal(sharesNumber('4346+4345', '4345'), true);
  assert.equal(sharesNumber('4346+4345', '434'), false);
});

test('settings of an older key count until the current key has its own', () => {
  const settings = { '2+1': { desktop: 1, sessions: ['a'] }, 3: { desktop: 3, sessions: ['b'] }, 4: { notSplitReason: 'Small', sessions: ['c'] } };
  assert.deepEqual(settingsOf(settings, '1'), { desktop: 1, sessions: ['a'] });
  assert.deepEqual(settingsOf(settings, '4+3'), { desktop: 3, notSplitReason: 'Small', sessions: ['b', 'c'], notSessions: [] });
  assert.deepEqual(settingsOf({ ...settings, 1: { desktop: 2 } }, '1'), { desktop: 2 });
  assert.deepEqual(settingsOf(settings, '9'), {});
});

test('tasks that are done together keep the labels of all of them', () => {
  assert.equal(settingsOf({ 1: { note: 'Ask Eva' }, 2: { note: 'Before Friday' } }, '1+2').note, 'Ask Eva\nBefore Friday');
  assert.equal(settingsOf({ 1: { note: 'Ask Eva' }, 2: { note: 'Ask Eva' } }, '1+2').note, 'Ask Eva');
  assert.equal(settingsOf({ 1: { note: 'Ask Eva' }, 2: { desktop: 2 } }, '1+2').note, 'Ask Eva');
});
