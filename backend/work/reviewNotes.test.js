// Run: node --test backend/work/reviewNotes.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const createWorkRouter = require('./router');
const { findReviewNote } = require('./reviewNotes');
const { config, createCockpit, pullRequest } = require('./testWorkspace');

const OK = [200, { ok: true }];
const colleague = { id: 'anna', displayName: 'Anna Novak' };
const review = (id, branch) => pullRequest(id, branch, { createdBy: colleague, workItemIds: [], description: '', lastMergeSourceCommit: { commitId: `c${id}` } });

async function setUp(t, reviews) {
  const cockpit = createCockpit(t);
  const open = { reviews };
  const router = createWorkRouter({
    cockpitDir: cockpit.cockpitDir, reviewsDir: `${cockpit.cockpitDir}/reviews`, broadcast: () => {}, loadSessions: async () => ({ sessions: [] }),
    loadReviews: async () => ({ config, userId: 'me', pullRequests: open.reviews, workItemTitles: {}, loadedAt: new Date().toISOString() })
  });
  const server = express().use(express.json()).use(router).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const send = async (method, url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body)
    });
    return [response.status, await response.json()];
  };
  const labels = async (query = '') => {
    const [, page] = await send('GET', `/project/reviews${query}`);
    return Object.fromEntries(page.changes.map(change => [change.key, [change.note, change.noteColor]]));
  };
  const label = body => send('PATCH', '/project/reviews/note', body);
  return { ...cockpit, open, send, label, labels };
}

test('a change of colleagues can have a label, and it stays when one of its PRs is merged', async t => {
  const { open, label, labels, read } = await setUp(t, [review(11, 'an/fix/#4001-x'), review(12, 'an/feat/#4001-y'), review(20, 'an/other')]);
  assert.deepEqual(await labels(), { 'pr-11': ['', 'purple'], 'pr-20': ['', 'purple'] });

  assert.deepEqual(await label({ pullRequestIds: [11, 12], note: ' After the release ', noteColor: 'orange' }), OK);
  assert.deepEqual(await labels(), { 'pr-11': ['After the release', 'orange'], 'pr-20': ['', 'purple'] });
  open.reviews = open.reviews.slice(1);
  assert.deepEqual((await labels('?refresh=1'))['pr-12'], ['After the release', 'orange']);

  assert.deepEqual(await label({ pullRequestIds: [12], note: '' }), OK);
  assert.deepEqual((await labels())['pr-12'], ['', 'purple']);
  assert.deepEqual(Object.keys(read('review-notes.json').pullRequests), ['11']);
});

test('a wrong label is refused, and a damaged file does not hide the PRs', async t => {
  const { send, label, write } = await setUp(t, [review(11, 'an/one')]);
  for (const body of [{ note: 'x' }, { pullRequestIds: [], note: 'x' }, { pullRequestIds: ['__proto__'], note: 'x' }, { pullRequestIds: [11], note: 'x'.repeat(301) },
    { pullRequestIds: [11], note: 'x', noteColor: 'unknown' }]) {
    assert.equal((await label(body))[0], 400);
  }
  write('review-notes.json', '{ half');
  const [status, page] = await send('GET', '/project/reviews');
  assert.deepEqual([status, page.changes.length, page.changes[0].note], [200, 1, '']);
  assert.match(page.problem, /review-notes\.json cannot be read/);
});

test('PRs that come together show the labels of all of them', () => {
  const notes = { 1: { note: 'Ask Eva' }, 2: { note: 'Later', noteColor: 'gray' }, 3: { note: 'Ask Eva' }, 4: 'wrong' };
  assert.deepEqual(findReviewNote(notes, [9, 2, 1, 3, 4]), { note: 'Later\nAsk Eva', noteColor: 'gray' });
  assert.deepEqual(findReviewNote(notes, [4, 9]), { note: '', noteColor: 'purple' });
});
