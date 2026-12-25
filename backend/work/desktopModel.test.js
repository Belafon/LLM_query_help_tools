// Run: node --test backend/work/desktopModel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDesktopOverview, findCopiesOfActiveItems } = require('./desktopModel');

const NOW = Date.parse('2026-01-02T10:00:00Z');
const config = {
  stateGroups: { active: ['Active'], notStarted: ['New'] },
  repos: [
    { name: 'Api', id: 'AAAA', repository: 'api-repo' },
    { name: 'Lib', id: 'BBBB', repository: 'lib-repo' },
    { name: 'Web', id: 'CCCC', repository: 'web-repo' }
  ],
  desktops: [1, 2, 3].map(number => ({ number, folder: `C:/work/Main${number === 1 ? '' : number}` }))
};
const CLEAN = { state: 'Nothing unsaved', isClean: true };

const task = (key, extra = {}) => ({
  key, title: `Task ${key}`, onlyRepo: null, items: key.split('+').map(id => ({ id: Number(id) })), pullRequests: [], ...extra
});
const pullRequest = (id, repo, branch) => ({ id, repo, branch, turn: { who: 'you', text: `Turn ${id}` } });
const branch = (repoId, name) => ({ repoId, name: `refs/heads/${name}` });
const copy = (name, branchName, { repo = 'api-repo', desktop = 'Main', submodules = [] } = {}) => ({
  name, branch: branchName, remoteUrl: `https://devops.example/_git/${repo}`, path: `H:/wt/${name}`, mainClonePath: `C:/work/${desktop}/${repo}`, submodules
});
const session = (id, desktop, title, extra = {}) => ({
  id, cwd: `C:\\work\\${desktop}`, title: `Session ${id}`, titleNumbers: [].concat(title), firstPromptNumbers: [], numberCounts: new Map(), worktrees: [], createdBranches: [],
  workFolders: [], tokens: 5, cacheWarmUntil: null, lastActivityAt: '2026-01-01T00:00:00Z', lastAnswer: 'Done', lastQuestion: 'Fix it', lastQuestionAt: '2026-01-01T00:00:00Z', isOpen: false, isWorking: false, ...extra
});

function build({ active = [], notStarted = [], related = {}, ...rest }) {
  return buildDesktopOverview({
    config,
    groups: { active, notStarted },
    priorities: { tasks: Object.fromEntries(Object.entries(related).map(([id, ids]) => [id, { related: ids }])) },
    taskSettings: {}, branches: [], copies: [], copyStates: new Map(), sessions: [], finishedPullRequests: [], openIds: [1001, 1999], now: NOW, ...rest
  });
}
const desktopsOf = input => Object.fromEntries([...build(input).assigned].map(([key, desktop]) => [key, [desktop.number, desktop.reason]]));
const firstTask = input => build(input).desktops.flatMap(desktop => desktop.tasks)[0];

test('the desktop is chosen by hand, then by session, repo copy, related task, and the fewest tasks', () => {
  const input = {
    active: [task('1001'), task('1002'), task('1003'), task('1004'), task('1005')],
    sessions: [session('a', 'Main2', [1001, 1002])],
    copies: [copy('x', 'fix/1001', { desktop: 'Main' }), copy('y', 'fix/1002', { desktop: 'Main' }), copy('z', 'fix/#1003-z', { desktop: 'Main' })],
    related: { 1004: [1999, 1003] },
    taskSettings: { 1001: { desktop: 3 } }
  };
  assert.deepEqual(desktopsOf(input), {
    1001: [3, 'You put the task on this desktop by hand'],
    1002: [2, 'Its Claude session runs in this desktop\'s folder'],
    1003: [1, 'Its repo copy was made from a repo in this desktop\'s folder'],
    1004: [1, 'The related task #1003 is active on this desktop'],
    1005: [2, 'This desktop has the fewest active tasks']
  });
});

test('the newest session decides, and a folder with a longer name is another desktop', () => {
  const sessions = [
    session('old', 'Main3', 1001),
    session('new', 'Main\\sub', 1001, { lastActivityAt: '2026-01-02T00:00:00Z' }),
    session('elsewhere', 'Main22', 1001, { lastActivityAt: '2026-01-03T00:00:00Z' })
  ];
  assert.deepEqual(desktopsOf({ active: [task('1001')], sessions }), { 1001: [1, 'Its newest Claude session runs in this desktop\'s folder'] });
});

test('a wrong desktop number in the file is ignored', () => {
  assert.deepEqual(desktopsOf({ active: [task('1001')], taskSettings: { 1001: { desktop: 9 } } }), { 1001: [1, 'This desktop has no active task'] });
});

test('each desktop suggests its best not-started task, and no task twice', () => {
  const { desktops } = build({
    active: [task('1001'), task('1002')],
    // Sorted by priority and effort already
    notStarted: [task('1010'), task('1011', { onlyRepo: 'Api' }), task('1012'), task('1013')],
    sessions: [session('a', 'Main', 1001), session('b', 'Main2', 1002)],
    related: { 1011: [1002], 1012: [1002] }
  });
  assert.deepEqual(desktops.map(desktop => [desktop.tasks.map(entry => entry.key), desktop.suggestedNext]), [
    [['1001'], { key: '1013', title: 'Task 1013', onlyRepo: null, reason: 'No other task that waits and can start here is more important' }],
    [['1002'], { key: '1011', title: 'Task 1011', onlyRepo: 'Api', reason: 'The related task #1002 is active on this desktop' }],
    [[], { key: '1010', title: 'Task 1010', onlyRepo: null, reason: 'This desktop has no active task' }]
  ]);
});

test('a more important task wins over one that belongs to the desktop, which wins only at the same priority', () => {
  const { desktops } = build({
    active: [task('1001'), task('1002'), task('1003')],
    notStarted: [task('1010', { priority: 8 }), task('1011', { priority: 8 }), task('1012', { priority: 8 }), task('1020', { priority: 1 })],
    // 1003 and 1020 have sessions in desktop 3's folder, and 1012 belongs to desktop 2
    sessions: [session('a', 'Main', 1001), session('b', 'Main2', [1002, 1012]), session('c', 'Main3', [1003, 1020])]
  });
  assert.deepEqual(desktops.map(desktop => [desktop.number, desktop.suggestedNext.key, desktop.suggestedNext.reason]), [
    [1, '1010', 'This desktop has the fewest active tasks'],
    [2, '1012', 'Its Claude session runs in this desktop\'s folder'],
    [3, '1011', 'Priority 8. No other task that waits and can start here is more important']
  ]);
});

test('a task that DevOps still calls new, but that has a PR, is never suggested', () => {
  const { desktops } = build({
    active: [task('1001')],
    notStarted: [task('1010', { priority: 8, pullRequests: [pullRequest(7, 'Web', 'feature/1010-x')] }), task('1011', { priority: 5 })],
    sessions: [session('a', 'Main', [1001, 1010])]
  });
  assert.deepEqual(desktops.map(desktop => desktop.suggestedNext?.key).filter(Boolean), ['1011']);
});

test('PRs, own branches and repo copies become one row per repo and branch, in the order of the repos', () => {
  const { repoRows } = firstTask({
    active: [task('1001', { pullRequests: [pullRequest(7, 'Web', 'feature/no-number')] })],
    branches: [branch('cccc', 'fix/1001'), branch('AAAA', 'fix/#1001-api'), branch('bbbb', 'fix/#1001-lib'), branch('AAAA', 'fix/11001')],
    copies: [copy('1001-api', 'fix/#1001-api'), copy('1001-old', null), copy('web', 'feature/no-number', { repo: 'web-repo' }), copy('local', 'try/1001', { repo: 'other-repo' })],
    copyStates: new Map([['H:/wt/1001-api', CLEAN]]),
    finishedPullRequests: [{ taskId: 1001, repo: 'Lib' }, { taskId: 1002, repo: 'Api' }]
  });
  assert.deepEqual(repoRows.map(row => [row.repo, row.branch, row.pullRequest && row.pullRequest.id, row.turn.text, row.copy]), [
    ['Api', 'fix/#1001-api', null, 'No PR yet', { path: 'H:/wt/1001-api', ...CLEAN }],
    ['Lib', 'fix/#1001-lib', null, 'An earlier PR is finished, no new PR is open', null],
    ['Web', 'feature/no-number', 7, 'Turn 7', null],
    ['Web', 'fix/1001', null, 'No PR yet', null],
    ['local', 'try/1001', null, 'No PR yet', { path: 'H:/wt/local', state: 'Git cannot read this copy', isClean: false }]
  ]);
});

test('two copies of the same branch are both shown', () => {
  const copies = [copy('a', 'fix/1001'), copy('b', 'fix/1001')];
  assert.deepEqual(firstTask({ active: [task('1001')], copies }).repoRows.map(row => row.copy.path), ['H:/wt/a', 'H:/wt/b']);
});

test('a session shows its folder, its repos and whether its cache is warm', () => {
  const copies = [copy('1001-api', 'fix/1001', { submodules: [{ path: 'src/Lib', remoteUrl: '../lib-repo' }] })];
  const { sessions } = firstTask({
    active: [task('1001')],
    copies,
    branches: [branch('CCCC', 'feature/deleted-copy')],
    sessions: [
      session('a', 'Main3', 1001, {
        lastActivityAt: '2026-01-02T09:00:00Z', cacheWarmUntil: '2026-01-02T10:20:00.000Z', tokens: 478000, isOpen: true,
        workFolders: ['h:/wt/1001-api/src/lib/a.cs', 'h:/wt/1001-api-old/b.cs', 'c:/elsewhere']
      }),
      session('b', 'Main3', 1001, { cacheWarmUntil: '2026-01-02T09:59:00.000Z', workFolders: ['h:/wt/1001-api'], createdBranches: ['feature/deleted-copy'] })
    ]
  });
  assert.deepEqual(sessions[0], {
    id: 'a', title: 'Session a', cwd: 'C:\\work\\Main3', folder: 'Main3', desktopNumber: 3, repos: ['Lib'], tokens: 478000,
    cache: { isWarm: true, warmUntil: '2026-01-02T10:20:00.000Z' }, isOpen: true, isWorking: false,
    lastActivityAt: '2026-01-02T09:00:00Z', lastQuestion: 'Fix it', lastQuestionAt: '2026-01-01T00:00:00Z',
    linkedBecause: 'The title of the session names #1001'
  });
  assert.deepEqual([sessions[1].repos, sessions[1].cache.isWarm], [['Api', 'Web'], false]);
});

test('only the 8 newest sessions are listed, and the rest is counted', () => {
  const sessions = Array.from({ length: 10 }, (value, index) => session(`s${index}`, 'Main', 1001, { lastActivityAt: `2026-01-01T00:00:0${index}Z` }));
  const found = firstTask({ active: [task('1001')], sessions });
  assert.deepEqual([found.sessions.length, found.sessions[0].id, found.olderSessionCount], [8, 's9', 2]);
  assert.equal('olderSessionCount' in firstTask({ active: [task('1001')], sessions: sessions.slice(0, 8) }), false);
});

test('subtasks take their branches and sessions, the task keeps the rest', () => {
  const found = firstTask({
    active: [task('1001')],
    branches: [branch('AAAA', 'fix/1001-a'), branch('CCCC', 'fix/1001-b'), branch('CCCC', 'no-number')],
    sessions: [session('a', 'Main', 1001), session('b', 'Main', []), session('c', 'Main', 1001)],
    taskSettings: { 1001: { notSplitReason: 'Old', split: { reason: 'Two parts', subtasks: [{ id: 'x', title: 'First', branches: ['fix/1001-a'], sessions: ['a', 'b'] }, { branches: ['no-number'] }, 'wrong'] } } }
  });
  const summary = part => [part.repoRows.map(row => row.branch), part.sessions.map(entry => entry.id)];
  assert.equal(found.split.reason, 'Two parts');
  assert.deepEqual(found.split.subtasks.map(({ id, title, brief, onlyRepo }) => [id, title, brief, onlyRepo]), [['x', 'First', '', 'Api'], ['2', '', '', 'Web']]);
  assert.deepEqual(found.split.subtasks.map(summary), [[['fix/1001-a'], ['a', 'b']], [['no-number'], []]]);
  assert.deepEqual(summary(found), [['fix/1001-b'], ['c']]);
  assert.equal(found.notSplitReason, '');
});

test('a task without subtasks can say why', () => {
  const found = firstTask({ active: [task('1001')], taskSettings: { 1001: { split: { subtasks: [] }, notSplitReason: 'Small enough' } } });
  assert.deepEqual([found.split, found.notSplitReason], [null, 'Small enough']);
});

test('git is asked only about copies of active tasks and of branches named by hand', () => {
  const item = (id, state) => ({ id, fields: { 'System.State': state } });
  const copies = [copy('a', 'fix/1001'), copy('b', 'fix/1002'), copy('c', 'by-hand'), copy('d', null), copy('e', 'fix/1003')];
  const taskSettings = { 1001: { split: { subtasks: [{ branches: ['by-hand'] }] } } };
  const found = findCopiesOfActiveItems([item(1001, 'Active'), item(1002, 'New'), item(1003, 'Unknown state')], copies, { stateGroups: config.stateGroups, taskSettings });
  assert.deepEqual(found.map(entry => entry.name), ['a', 'c', 'e']);
});
