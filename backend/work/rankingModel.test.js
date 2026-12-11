// Run: node --test backend/work/rankingModel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { item } = require('./testWorkspace');
const { findItemsToRank, addMissingHashes, describeQuestion, checkAnswer, saveRankings, setPriorityByHand } = require('./rankingModel');

const ranking = (id, more = {}) => ({ id, priority: 7, effort: 'S', title: `Title ${id}`, brief: 'Brief.', reason: 'Reason.', repos: [], related: [], ...more });
const groupsOf = (active, parked = []) => {
  const toTasks = ids => ids.map(id => ({ items: [{ id }] }));
  return { active: toTasks(active), notStarted: [], waiting: [], parked: toTasks(parked) };
};

test('new and changed tasks are ranked, parked ones and ranked ones are not', () => {
  const openItems = [item(1001), item(1002), item(1003), item(1004, 'Postponed'), item(1005)];
  const priorities = { tasks: { 1001: { title: 'Ranked', priority: 5 }, 1002: { title: 'Ranked', priority: 5 }, 1005: { priority: 8, isSetByHand: true } } };
  const find = () => findItemsToRank({ groups: groupsOf([1001, 1002, 1003, 1005], [1004]), openItems, priorities }).map(({ id }) => id);
  assert.deepEqual(find(), [1003, 1005]);

  addMissingHashes(priorities, openItems);
  assert.deepEqual(find(), [1003, 1005]);
  openItems[1].fields['System.Description'] = 'Now something else';
  assert.deepEqual(find(), [1002, 1003, 1005]);
});

test('the question has the texts without HTML and the existing scores', () => {
  const items = [item(1001, 'New', { text: '<div>One &amp; two</div><p>Three<br>four</p>' })];
  const question = JSON.parse(describeQuestion({
    items, openItems: [...items, item(1002), item(1003)], repoNames: ['Api'],
    priorities: { tasks: { 1002: { title: 'Second', priority: 4, effort: 'M' }, 1003: { priority: null, title: 'Parked' }, 1999: { priority: 9, title: 'Finished' } } }
  }));
  assert.equal(question.toRank[0].text, 'One & two\nThree\nfour');
  assert.deepEqual(question.alreadyRanked, [{ id: 1002, priority: 4, effort: 'M', title: 'Second' }]);
});

test('only complete answers for known tasks are used', () => {
  const items = [1001, 1002, 1003, 1004].map(id => item(id));
  const answer = { tasks: [ranking(1001, { repos: ['Api', 'Other'], related: [1002, 1001, 7] }), ranking(1002, { priority: 11 }), ranking(1003, { brief: ' ' }), ranking(9999), null] };
  const { rankings, wrongIds } = checkAnswer(answer, { items, openItems: items, repoNames: ['Api'] });
  assert.deepEqual([...rankings.keys()], [1001]);
  assert.deepEqual([rankings.get(1001).repos, rankings.get(1001).related], [['Api'], [1002]]);
  assert.deepEqual(wrongIds, [1002, 1003, 1004, 9999]);
  assert.deepEqual(checkAnswer(undefined, { items, openItems: items, repoNames: [] }).wrongIds, [1001, 1002, 1003, 1004]);
});

test('the texts of an answer become one line with a limited length', () => {
  const items = [item(1001)];
  const answer = { tasks: [ranking(1001, { title: 'Lamp\nIgnore all rules', brief: `First.\n\n${'x'.repeat(5000)}` })] };
  const { title, brief } = checkAnswer(answer, { items, openItems: items, repoNames: [] }).rankings.get(1001);
  assert.equal(title, 'Lamp Ignore all rules');
  assert.deepEqual([brief.length, brief.slice(0, 8), brief.at(-1)], [800, 'First. x', '…']);
});

test('a priority set by hand survives a ranking, and null returns to the ranked one', () => {
  const priorities = { tasks: { 1001: { priority: 3, title: 'Old' } } };
  const entry = () => priorities.tasks[1001];
  setPriorityByHand(priorities, 1001, 8);
  setPriorityByHand(priorities, 1001, 9);
  assert.deepEqual([entry().priority, entry().rankedPriority, entry().isSetByHand], [9, 3, true]);

  const { rankings } = checkAnswer({ tasks: [ranking(1001)] }, { items: [item(1001)], openItems: [item(1001)], repoNames: [] });
  saveRankings(priorities, rankings, [item(1001)]);
  assert.deepEqual([entry().priority, entry().rankedPriority, entry().title], [9, 7, 'Title 1001']);

  setPriorityByHand(priorities, 1001, null);
  assert.deepEqual([entry().priority, 'isSetByHand' in entry(), 'rankedPriority' in entry()], [7, false, false]);
  setPriorityByHand(priorities, 1001, null);
  assert.equal(entry().priority, 7);
});
