// Run with: node --test "backend/taskStatus/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SESSION, createCockpit, report, run, start } = require('./testWorkspace');
const { appendStatus, readHistory } = require('./statusHistory');

const TEXTS = ['--now', 'The lamp code is written', '--last', 'Tests passed', '--next', 'Open a pull request'];

test('a status is saved for the linked task and shown for checking', t => {
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001']);
  const result = report(cockpit, [...TEXTS, '--needs-you', 'choose a colour', '--step', '6 of 10']);

  assert.equal(result.status, 0, result.stderr);
  const [{ at, ...status }] = cockpit.statuses('9001');
  assert.ok(Date.now() - Date.parse(at) < 60000);
  // The user answers what the session needs in that session
  assert.deepEqual(status, {
    sessionId: SESSION, subtask: null, source: 'claude', now: 'The lamp code is written', last: 'Tests passed',
    next: 'Open a pull request', needsYou: 'choose a colour', step: '6 of 10', askedIn: SESSION
  });
  assert.match(result.stdout, /Needs you: choose a colour/);
  assert.match(result.stdout, /--replace within 2 minutes/);
});

test('a command of a Claude session may leave out --session', t => {
  const cockpit = createCockpit(t);
  const withoutSession = env => run('taskStatus.js', cockpit, { args: ['--task', '9001', ...TEXTS], env });
  assert.match(withoutSession({}).stderr, /"session" is missing/);
  assert.equal(withoutSession({ CLAUDE_CODE_SESSION_ID: SESSION }).status, 0);
  assert.deepEqual(cockpit.statuses('9001').map(status => status.sessionId), [SESSION]);
  assert.deepEqual(cockpit.links(), { [SESSION]: ['9001'] });
});

test('--task links the session, and one number finds a joined task', t => {
  const cockpit = createCockpit(t);
  assert.equal(report(cockpit, [...TEXTS, '--task', '#9003']).status, 0);
  assert.deepEqual(cockpit.links(), { [SESSION]: ['9004+9003'] });
  assert.equal(cockpit.statuses('9004+9003').length, 1);
  assert.equal(report(cockpit, TEXTS).status, 0, 'the link is used from now on');
});

test('a session that checks all tasks reports their statuses, but is linked to none of them', t => {
  const cockpit = createCockpit(t);
  cockpit.write('check-sessions.json', { sessions: [{ id: SESSION, cwd: 'C:/Demo/App', title: 'Check all tasks', startedAt: '2026-01-01T10:00:00.000Z' }] });
  assert.equal(report(cockpit, [...TEXTS, '--task', '9001']).status, 0);
  assert.equal(report(cockpit, [...TEXTS, '--task', '#9003']).status, 0);
  assert.deepEqual([cockpit.statuses('9001').length, cockpit.statuses('9004+9003').length], [1, 1]);
  assert.deepEqual(cockpit.links(), {});
});

const ASKING = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('a check writes the statuses of many tasks with one list, and names the session that asks', t => {
  const cockpit = createCockpit(t, { 9001: { split: { subtasks: [{ id: '1', title: 'Switch' }] } } });
  cockpit.write('check-sessions.json', { sessions: [{ id: SESSION, cwd: 'C:/Demo/App', title: 'Check all tasks', startedAt: '2026-01-01T10:00:00.000Z' }] });
  const list = [
    { task: '9001', now: 'Waits for "Anna"', next: 'Anna reviews PR 7', needsYou: 'Answer the 2 questions of the session', askedIn: ASKING },
    { task: '9001', subtask: '1', now: 'Done: PR 7 was merged', next: 'Nothing' },
    { task: '#9003', now: 'Done: PR 8 was merged', next: 'Close the task in DevOps', needsYou: 'Close the task in DevOps' }
  ];
  const result = report(cockpit, ['--stdin'], JSON.stringify(list));

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Saved 3 statuses: 9001; 9001, subtask 1; 9004\+9003\./);
  const [whole, subtask] = cockpit.statuses('9001');
  assert.deepEqual([whole.now, whole.askedIn, subtask.subtask, subtask.askedIn], ['Waits for "Anna"', ASKING, '1', undefined]);
  // A check only reports what others need, so its own session is not the one to answer in
  assert.equal(cockpit.statuses('9004+9003')[0].askedIn, undefined);
  assert.deepEqual(cockpit.links(), {});
});

test('a list with one wrong status saves nothing and names every problem', t => {
  const cockpit = createCockpit(t);
  const list = [
    { task: '9001', now: 'Fine', next: 'Fine' },
    { now: 'No task', next: 'x' },
    { task: '9999', now: 'Unknown task', next: 'x' },
    { task: '9002', now: 'Bad session', next: 'x', needsYou: 'Answer', askedIn: 'not-a-session' }
  ];
  const result = report(cockpit, ['--stdin'], JSON.stringify(list));

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Nothing was saved\./);
  assert.match(result.stderr, /Status 2: "task" is missing/);
  assert.match(result.stderr, /Status 3 \(task 9999\): Unknown task 9999/);
  assert.match(result.stderr, /Status 4 \(task 9002\): "askedIn" must be the id of a Claude session/);
  assert.equal(fs.existsSync(path.join(cockpit.folder, 'status')), false);
  assert.match(report(cockpit, ['--stdin'], '[]').stderr, /The list on stdin is empty/);
  assert.match(report(cockpit, ['--stdin'], '[{"task":"9001","nov":"x"}]').stderr, /Unknown fields on stdin in status 1: nov/);
});

test('--asked-in names another session that waits for the answer', t => {
  const cockpit = createCockpit(t);
  assert.equal(report(cockpit, [...TEXTS, '--task', '9001', '--needs-you', 'Answer it', '--asked-in', ASKING]).status, 0);
  assert.equal(cockpit.statuses('9001')[0].askedIn, ASKING);
  assert.equal(report(cockpit, [...TEXTS, '--task', '9002']).status, 0);
  assert.equal(cockpit.statuses('9002')[0].askedIn, undefined, 'nothing waits for the user');
});

test('with several linked tasks nothing is written and they are listed', t => {
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001', '9002']);
  const result = report(cockpit, TEXTS);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /9001 {2}The lamp stays on\n {2}9002 {2}The door is slow/);
  assert.equal(fs.existsSync(path.join(cockpit.folder, 'status')), false);
});

test('mistakes are explained and nothing is written', t => {
  const cockpit = createCockpit(t);
  const mistakes = [
    [['--task', '9001', '--last', 'x'], /"now" is missing.\n"next" is missing/],
    [[...TEXTS, '--task', '8888'], /Unknown task 8888/],
    [TEXTS, /not linked to a task/],
    [['--task', '9001', '--now', 'x'.repeat(301), '--next', 'y'], /"now" has 301 characters/],
    [[...TEXTS, '--task', '9001', '--subtask', '2'], /has no subtasks/],
    [[...TEXTS, 'leftover'], /--stdin/]
  ];
  for (const [args, message] of mistakes) {
    const result = report(cockpit, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
  }
  assert.equal(fs.existsSync(path.join(cockpit.folder, 'status')), false);
});

test('JSON on stdin keeps quotes, Czech characters and special characters', t => {
  const cockpit = createCockpit(t);
  const now = 'Příliš "žluťoučký" kůň & <b> $HOME `x` 100% \\ it\'s';
  const result = report(cockpit, ['--stdin'], `\uFEFF${JSON.stringify({ task: 9001, now, next: 'two\nlines' })}`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(cockpit.statuses('9001')[0].now, now);
  assert.equal(cockpit.statuses('9001')[0].next, 'two lines');
  assert.match(report(cockpit, ['--stdin'], '{"nov":"x"}').stderr, /Unknown fields on stdin: nov/);
});

test('--replace hides only a status of the same session from the last 2 minutes', t => {
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001']);
  const line = (at, sessionId, now) => `${JSON.stringify({ at, sessionId, subtask: null, source: 'claude', now, next: 'n' })}\n`;
  const minutesAgo = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  fs.mkdirSync(path.dirname(cockpit.statusFile('9001')), { recursive: true });
  fs.writeFileSync(cockpit.statusFile('9001'), line(minutesAgo(3), SESSION, 'old') + line(minutesAgo(1), 'other', 'other'));

  const visible = () => readHistory({ folder: cockpit.folder }, '9001').map(status => status.now);
  assert.match(report(cockpit, ['--now', 'first', '--next', 'n', '--replace']).stdout, /so this is a new one/);
  report(cockpit, ['--now', 'second', '--next', 'n', '--replace']);
  report(cockpit, ['--now', 'third', '--next', 'n', '--replace']);
  assert.deepEqual(visible(), ['old', 'other', 'third']);
  assert.equal(cockpit.statuses('9001').length, 5, 'nothing is deleted from the file');
});

test('a damaged line is skipped, and half a line at the end does not damage the next status', t => {
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001']);
  fs.mkdirSync(path.dirname(cockpit.statusFile('9001')), { recursive: true });
  fs.writeFileSync(cockpit.statusFile('9001'), 'null\n{"at":"2026-01-');
  assert.equal(report(cockpit, TEXTS).status, 0);
  assert.equal(readHistory({ folder: cockpit.folder }, '9001').length, 1);
});

test('--unlink removes a link, but not one that the user made', t => {
  const cockpit = createCockpit(t, { 9002: { sessions: [SESSION] } });
  cockpit.link(SESSION, ['9001', '9004+9003']);
  assert.match(report(cockpit, ['--unlink', '#9003']).stdout, /not linked to task 9004\+9003 any more/);
  assert.deepEqual(cockpit.links(), { [SESSION]: ['9001'] });
  assert.match(report(cockpit, ['--unlink', '9002']).stderr, /only the user can remove it/);
});

test('the history of a task contains what was reported under its older keys', t => {
  const cockpit = createCockpit(t);
  const workspace = { folder: cockpit.folder };
  for (const [key, at] of [['9004+9003', 2], ['9003', 1], ['9004', 3], ['9001', 4], ['19003', 5]]) {
    appendStatus(workspace, key, { at: `2026-01-0${at}T00:00:00Z`, now: key });
  }
  const read = key => readHistory(workspace, key).map(status => status.now);
  assert.deepEqual(read('9003'), ['9003', '9004+9003']);
  assert.deepEqual(read('9003+9004'), ['9003', '9004+9003', '9004']);
});

test('--split keeps known ids, gives new ones and never uses an old id again', t => {
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001']);
  const split = (...subtasks) => report(cockpit, ['--split'], JSON.stringify({ reason: 'Two parts', subtasks }));
  const saved = () => JSON.parse(fs.readFileSync(path.join(cockpit.folder, 'tasks.json'), 'utf8')).tasks['9001'];
  assert.match(split({ title: 'Switch' }, { title: 'Cable', branches: ['fix/cable'] }).stdout, /1 = Switch\n2 = Cable/);
  report(cockpit, [...TEXTS, '--subtask', '2']);
  split({ title: 'Switch' });
  split({ title: 'Bulb' }, { id: '1', title: 'The switch' });
  assert.deepEqual(saved().split.subtasks.map(({ id, title }) => [id, title]), [['3', 'Bulb'], ['1', 'The switch']]);

  assert.match(report(cockpit, ['--split'], '{"subtasks":[{"title":"x"}]}').stderr, /"reason" is missing/);
  assert.match(split({ brief: 'x' }).stderr, /"title of a subtask" is missing/);
  assert.match(report(cockpit, ['--not-split-reason', 'Small']).stderr, /Remove the split first/);
  assert.equal(report(cockpit, ['--task', '9002', '--not-split-reason', 'One small fix']).status, 0);
});

test('a subtask must exist', t => {
  const cockpit = createCockpit(t, { 9001: { split: { subtasks: [{ id: '1', title: 'Switch' }] } } });
  assert.equal(report(cockpit, [...TEXTS, '--task', '9001', '--subtask', '1']).status, 0);
  assert.equal(cockpit.statuses('9001')[0].subtask, '1');
  assert.match(report(cockpit, [...TEXTS, '--task', '9001', '--subtask', '7']).stderr, /no subtask 7[\s\S]*1 {2}Switch/);
});

test('many processes at once lose no status and no link', async t => {
  const cockpit = createCockpit(t);
  const sessions = Array.from({ length: 16 }, (_, index) => `session-${index}`);
  const exitCodes = await Promise.all(sessions.map(session =>
    start('taskStatus.js', cockpit, ['--session', session, '--task', '9001', '--now', session, '--next', 'n'])));
  assert.deepEqual(exitCodes, sessions.map(() => 0));
  assert.deepEqual(Object.keys(cockpit.links()).sort(), [...sessions].sort());
  assert.deepEqual(cockpit.statuses('9001').map(status => status.now).sort(), [...sessions].sort());
  assert.deepEqual(fs.readdirSync(cockpit.folder).filter(name => /lock|tmp/.test(name)), []);
});

test('a lock that a crashed process left behind is removed', t => {
  const cockpit = createCockpit(t);
  const lock = path.join(cockpit.folder, 'session-links.json.lock');
  fs.writeFileSync(lock, '');
  fs.utimesSync(lock, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  assert.equal(report(cockpit, [...TEXTS, '--task', '9001']).status, 0);
});

test('a subtask that was written by hand without an id is known by its number', t => {
  const cockpit = createCockpit(t, { 9001: { split: { subtasks: [{ title: 'Switch' }, { title: 'Cable' }] } } });
  assert.equal(report(cockpit, [...TEXTS, '--task', '9001', '--subtask', '2']).status, 0);
  assert.match(report(cockpit, [...TEXTS, '--task', '9001', '--subtask', '7']).stderr, /1 {2}Switch\n {2}2 {2}Cable/);
});
