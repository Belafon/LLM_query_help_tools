// Run: node --test backend/work/sessionStates.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionStates, describeStates, findState } = require('./sessionStates');

const NOW = Date.parse('2026-01-20T10:00:00.000Z');
const session = (values = {}) => ({ id: 'one', title: 'One', isWorking: false, isWaiting: false, isTurnFinished: false, lastActivityAt: '2026-01-20T09:00:00.000Z', ...values });

test('the state of a session comes from the transcript, the open terminals and the runner', () => {
  assert.equal(findState(session({ isTurnFinished: true })), 'finished');
  assert.equal(findState(session({ isWorking: true })), 'working');
  assert.equal(findState(session({ isTurnFinished: true, isWorking: true })), 'working');
  assert.equal(findState(session({ isWaiting: true })), 'waiting');
  assert.equal(findState(session({ isWaiting: true, isTurnFinished: true })), 'finished');
  assert.equal(findState(session({ isWorking: true }), 'waitingForYou'), 'waiting');
  assert.equal(findState(session({ isTurnFinished: true }), 'working'), 'working');
  assert.equal(findState(session(), 'failed'), 'stopped');
  assert.equal(findState(session({ isTurnFinished: true, stoppedAt: '2026-01-20T09:01:00.000Z' }), 'idle'), 'stopped');
  assert.equal(findState(session({ stoppedAt: '2026-01-20T09:01:00.000Z' }), 'working'), 'working');
  assert.equal(findState(session(), 'interrupted'), 'stopped');
  // It went on in a terminal after it had stopped here
  assert.equal(findState(session({ isTurnFinished: true }), 'interrupted'), 'finished');
  assert.equal(findState(session(), 'idle'), null);
});

test('old sessions and ones without a known state are left out', () => {
  const states = describeStates([
    session({ isTurnFinished: true }), session({ id: 'unknown' }), session({ id: 'old', isTurnFinished: true, lastActivityAt: '2026-01-01T09:00:00.000Z' })
  ], [], NOW);
  assert.deepEqual(states, { one: { state: 'finished', at: '2026-01-20T09:00:00.000Z', title: 'One' } });
});

test('requests at the same time share one read, a failed read is not kept, and the runner may be away', async () => {
  let time = NOW;
  let reads = 0;
  let isBroken = false;
  const getStates = createSessionStates({
    getFolders: async () => ['C:/App'], runnerUrl: 'http://127.0.0.1:1', now: () => time,
    loadSessions: async folders => {
      assert.deepEqual(folders, ['C:/App']);
      reads += 1;
      if (isBroken) throw new Error('No');
      return { sessions: [session({ isTurnFinished: true })] };
    }
  });
  const [first] = await Promise.all([getStates('ws'), getStates('ws')]);
  assert.deepEqual([first.one.state, reads], ['finished', 1]);
  time += 5000;
  isBroken = true;
  await assert.rejects(getStates('ws'));
  isBroken = false;
  assert.equal((await getStates('ws')).one.state, 'finished');
  assert.equal(reads, 3);
});
