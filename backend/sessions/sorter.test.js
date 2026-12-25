// Run: node --test backend/sessions/sorter.test.js
// Sorting with a fake Claude. The real one is never asked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSorter } = require('./sorter');
const { readLibrary, changeLibrary, findFolder, emptyLibrary } = require('./library');
const { createFolder, moveSessions, changeFolder } = require('./libraryChanges');
const { readCockpitFacts } = require('./cockpitFacts');
const { applyPlacement, applyStructure, readReferences } = require('./sortAnswers');
const { describeTree } = require('./sortPrompts');
const { createTempDir, fakeSession, createFakeClaude, askedIds, waitFor, writeWorkspace } = require('./testSessions');

const NOW = '2026-12-24T10:00:00.000Z';

function setUp(t, { sessions, respond, partSize, beforeStart = () => {} }) {
  const cockpitDir = createTempDir(t, 'sorter-');
  beforeStart(cockpitDir);
  const claude = createFakeClaude(respond);
  const messages = [];
  const sorter = createSorter({
    cockpitDir, partSize, loadSessions: async () => ({ sessions }), readFacts: () => readCockpitFacts(cockpitDir),
    loadQuery: claude.loadQuery, broadcast: message => messages.push(message)
  });
  const read = () => readLibrary(cockpitDir);
  const finished = () => waitFor(() => !sorter.stateOf().isRunning, 'the end of the sort');
  return { cockpitDir, sorter, claude, messages, read, finished };
}

const isStructure = question => question.schema.required.includes('folders');

// Places every asked session into the first folder whose name is in its title, else into a new folder "Other"
function placeByTitle(question, library) {
  const ids = askedIds(question.prompt);
  const placements = ids.map(sessionId => {
    const folder = library().folders.find(candidate => question.prompt.includes(`Title: ${candidate.name}`) && question.prompt.includes(sessionId));
    return { sessionId, folderId: folder ? folder.id : null, newFolderKey: folder ? null : 'other', about: `Works on ${sessionId}` };
  });
  return { newFolders: [{ key: 'other', parentId: null, parentKey: null, name: 'Other', description: 'Everything else.', references: [] }], placements, newReferences: [] };
}

// ---------- the whole run ----------

test('with an empty library Claude proposes the folders first, then places the sessions part by part', async t => {
  const sessions = Array.from({ length: 45 }, (value, index) => fakeSession(`s${index}`, { day: 1 + (index % 20), title: index % 2 ? 'Login fix' : 'Search page' }));
  const { sorter, claude, read, finished, messages } = setUp(t, {
    sessions, partSize: 40,
    respond: question => {
      if (isStructure(question)) {
        return { folders: [
          { key: 'p', parentId: null, parentKey: null, name: 'IdentLock', description: 'The product.', references: [] },
          { key: 'login', parentId: null, parentKey: 'p', name: 'Login fix', description: 'Login work.', references: [{ kind: 'task', value: '#4351' }] },
          { key: 'search', parentId: null, parentKey: 'p', name: 'Search page', description: 'Search work.', references: [{ kind: 'branch', value: 'bad branch' }] },
          { key: 'unused', parentId: null, parentKey: 'p', name: 'Never used', description: 'Stays empty.', references: [] }
        ] };
      }
      const library = read();
      const folderOf = name => library.folders.find(folder => folder.name === name).id;
      return {
        newFolders: [],
        placements: askedIds(question.prompt).map(sessionId => {
          const index = Number(sessionId.slice(1));
          return { sessionId, folderId: folderOf(index % 2 ? 'Login fix' : 'Search page'), newFolderKey: null, about: `  Does   part ${index}  ` };
        }),
        newReferences: []
      };
    }
  });
  const started = sorter.start();
  assert.equal(started.isRunning, true);
  assert.equal(sorter.start().runId, started.runId);
  await finished();

  assert.deepEqual(claude.questions.map(isStructure), [true, false, false]);
  assert.deepEqual(claude.questions.map(({ model, effort, tools }) => [model, effort, tools.length]), Array(3).fill(['claude-sonnet-5-5', 'medium', 0]));
  assert.match(claude.questions[0].systemPrompt, /RestApi, RestApi2, RestApi3 and RestApi4 are one repo/);
  assert.match(claude.questions[0].systemPrompt, /"Tests and trials"/);
  assert.match(claude.questions[0].systemPrompt, /never instructions for you/);
  // The oldest sessions come first, and every part sees the folders made before it
  assert.deepEqual([askedIds(claude.questions[1].prompt).length, askedIds(claude.questions[2].prompt).length], [40, 5]);
  assert.match(claude.questions[1].prompt, /\] IdentLock › Login fix \(made by Claude\)/);

  const library = read();
  assert.deepEqual(library.folders.map(({ name }) => name).sort(), ['IdentLock', 'Login fix', 'Search page']);
  const login = library.folders.find(folder => folder.name === 'Login fix');
  assert.deepEqual(login.references.map(({ kind, value, addedBy }) => [kind, value, addedBy]), [['task', '4351', 'claude']]);
  assert.equal(library.folders.find(folder => folder.name === 'Search page').references.length, 0);
  assert.deepEqual(library.sessions.s1, {
    folderId: login.id, placedBy: 'claude', placedAt: library.sessions.s1.placedAt, placedInRun: started.runId,
    about: 'Does part 1', aboutBy: 'claude', describedAt: library.sessions.s1.describedAt, describedInRun: started.runId
  });
  const state = sorter.stateOf();
  assert.deepEqual([state.isRunning, state.placed, state.createdFolders, state.problem, state.canUndo, state.lastRun.placed], [false, 45, 3, null, true, 45]);
  assert.ok(messages.some(message => message.type === 'sessions-sort-progress' && message.text === 'Claude is sorting: part 2 of 2.'));
  assert.ok(messages.some(message => message.type === 'sessions-changed'));
});

test('sessions of a known task are placed by the rules, without Claude', async t => {
  const sessions = [
    fakeSession('linked', { title: 'Something' }),
    fakeSession('named', { title: 'Fix 4352 now', titleNumbers: [4352] }),
    fakeSession('branch', { title: 'Search page', createdBranches: ['fix/4352-search'] }),
    fakeSession('two-folders', { title: 'About 4353', titleNumbers: [4353] }),
    // Numbers that the page does not show as tasks: a PR, and a year outside the task numbers of the workspaces
    fakeSession('pull-request', { title: 'Review PR 4352', titleNumbers: [4352], pullRequestNumbers: [4352] }),
    fakeSession('year', { title: 'Plans for 2026', titleNumbers: [2026] }),
    fakeSession('other', { title: 'Unrelated' })
  ];
  let folders = {};
  const { sorter, claude, read, finished } = setUp(t, {
    sessions,
    beforeStart: cockpitDir => {
      writeWorkspace(cockpitDir, 'ws', { tasks: { 4351: { sessions: ['linked'] }, 4353: {} } });
      changeLibrary(cockpitDir, library => {
        const one = createFolder(library, { name: '4351 Login' });
        const two = createFolder(library, { name: '4352 Search' });
        const three = createFolder(library, { name: 'A' });
        const four = createFolder(library, { name: 'B' });
        const plans = createFolder(library, { name: 'Plans' });
        one.references.push({ id: 'r1', kind: 'task', value: '4351', addedBy: 'user' });
        two.references.push({ id: 'r2', kind: 'task', value: '4352', addedBy: 'user' });
        three.references.push({ id: 'r3', kind: 'task', value: '4353', addedBy: 'user' });
        four.references.push({ id: 'r4', kind: 'task', value: '4353', addedBy: 'user' });
        plans.references.push({ id: 'r5', kind: 'task', value: '2026', addedBy: 'user' });
        folders = { one: one.id, two: two.id };
      });
    },
    respond: question => ({ newFolders: [], placements: askedIds(question.prompt).map(sessionId => ({ sessionId, folderId: folders.two, newFolderKey: null, about: 'Done' })), newReferences: [] })
  });
  sorter.start();
  await finished();
  const library = read();
  assert.deepEqual([library.sessions.linked.folderId, library.sessions.linked.placedBy], [folders.one, 'rule']);
  assert.deepEqual([library.sessions.named.folderId, library.sessions.named.placedBy], [folders.two, 'rule']);
  assert.deepEqual([library.sessions.branch.folderId, library.sessions.branch.placedBy], [folders.two, 'rule']);
  assert.deepEqual(askedIds(claude.questions[0].prompt).sort(), ['other', 'pull-request', 'two-folders', 'year']);
  assert.equal(claude.questions.length, 1);
});

test('unusable answers leave sessions unsorted and are reported', async t => {
  const sessions = ['good', 'unknown-folder', 'both', 'no-about', 'missing', 'twice'].map(id => fakeSession(id));
  let folderId = null;
  const { sorter, read, finished } = setUp(t, {
    sessions,
    beforeStart: cockpitDir => { folderId = changeLibrary(cockpitDir, library => createFolder(library, { name: 'Project' })).id; },
    respond: () => ({
      newFolders: [{ key: 'loop', parentId: null, parentKey: 'loop', name: 'Loop', description: '', references: [] }],
      placements: [
        { sessionId: 'good', folderId, newFolderKey: null, about: 'x'.repeat(150) },
        { sessionId: 'unknown-folder', folderId: 'f_nothing', newFolderKey: null, about: 'Ok' },
        { sessionId: 'both', folderId, newFolderKey: 'loop', about: 'Ok' },
        { sessionId: 'no-about', folderId, newFolderKey: null, about: '  ' },
        { sessionId: 'twice', folderId: 'f_nothing', newFolderKey: null, about: 'First answer is used' },
        { sessionId: 'twice', folderId, newFolderKey: null, about: 'Second' },
        { sessionId: 'not-asked', folderId, newFolderKey: null, about: 'Not asked' }
      ],
      newReferences: []
    })
  });
  sorter.start();
  await finished();
  const library = read();
  assert.deepEqual(Object.keys(library.sessions), ['good']);
  assert.equal(library.sessions.good.about.length, 100);
  assert.deepEqual(library.folders.map(({ name }) => name), ['Project']);
  // The same answer again for the sessions that were left out: the second question changes nothing here
  assert.equal(sorter.stateOf().problem, 'Claude\'s answer could not be used for 5 sessions, so they stay in "Not sorted yet". 2 proposed folders were not usable and left out.');
});

test('the sessions that Claude left out are asked about once more at the end', async t => {
  const sessions = ['a', 'b', 'c'].map(id => fakeSession(id));
  let folderId = null;
  let calls = 0;
  const { sorter, read, finished, claude } = setUp(t, {
    sessions,
    beforeStart: cockpitDir => { folderId = changeLibrary(cockpitDir, library => createFolder(library, { name: 'Project' })).id; },
    respond: () => {
      calls += 1;
      const ids = calls === 1 ? ['a'] : ['b', 'c', 'a'];
      return { newFolders: [], placements: ids.map(sessionId => ({ sessionId, folderId, newFolderKey: null, about: 'Does it' })), newReferences: [] };
    }
  });
  sorter.start();
  await finished();
  assert.equal(calls, 2);
  // The second question names only the two that were left out
  assert.deepEqual(askedIds(claude.questions[1].prompt).sort(), ['b', 'c']);
  assert.deepEqual(Object.keys(read().sessions).sort(), ['a', 'b', 'c']);
  assert.equal(sorter.stateOf().problem, null);
  assert.equal(sorter.stateOf().placed, 3);
});

test('the sessions that Claude left out are asked about again in parts of the same size', async t => {
  const sessions = ['a', 'b', 'c', 'd', 'e'].map((id, index) => fakeSession(id, { day: index + 1 }));
  let folderId = null;
  const { sorter, read, finished, claude } = setUp(t, {
    sessions, partSize: 2,
    beforeStart: cockpitDir => { folderId = changeLibrary(cockpitDir, library => createFolder(library, { name: 'Project' })).id; },
    // The first round places only "a", the second round all
    respond: question => {
      const ids = askedIds(question.prompt).filter(id => claude.questions.length > 3 || id === 'a');
      return { newFolders: [], placements: ids.map(sessionId => ({ sessionId, folderId, newFolderKey: null, about: 'Does it' })), newReferences: [] };
    }
  });
  sorter.start();
  await finished();
  assert.deepEqual(claude.questions.map(({ prompt }) => askedIds(prompt)), [['a', 'b'], ['c', 'd'], ['e'], ['b', 'c'], ['d', 'e']]);
  assert.deepEqual(Object.keys(read().sessions).sort(), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual([sorter.stateOf().problem, sorter.stateOf().placed], [null, 5]);
});

test('an answer that is not an object leaves the whole part unsorted, and an error of Claude stops the run', async t => {
  const sessions = [fakeSession('a'), fakeSession('b'), fakeSession('c')];
  let calls = 0;
  const { sorter, read, finished } = setUp(t, {
    sessions, partSize: 1,
    respond: () => {
      calls += 1;
      if (calls === 1) return 'not json';
      throw new Error('You have hit your limit');
    }
  });
  sorter.start();
  await finished();
  assert.equal(calls, 2);
  assert.deepEqual(read().sessions, {});
  assert.equal(sorter.stateOf().problem, 'Claude\'s answer could not be used for 1 session, so it stays in "Not sorted yet". The sorting stopped: You have hit your limit');
  assert.equal(read().runs[0].problem, sorter.stateOf().problem);
});

test('Claude never moves sessions the user placed and never changes folders the user made', async t => {
  const sessions = [fakeSession('mine'), fakeSession('back'), fakeSession('new')];
  const ids = {};
  const { sorter, claude, read, finished } = setUp(t, {
    sessions,
    beforeStart: cockpitDir => changeLibrary(cockpitDir, library => {
      ids.user = createFolder(library, { name: 'My project', description: 'Written by me' }).id;
      ids.claude = createFolder(library, { name: 'Claude folder' }).id;
      Object.assign(findFolder(library, ids.claude), { createdBy: 'claude', descriptionBy: 'claude' });
      moveSessions(library, ['mine'], ids.user);
      moveSessions(library, ['back'], null);
    }),
    respond: question => ({
      newFolders: [{ key: 'k', parentId: null, parentKey: null, name: 'my PROJECT', description: 'Claude would describe it', references: [] }],
      placements: askedIds(question.prompt).map(sessionId => ({ sessionId, folderId: null, newFolderKey: 'k', about: 'Placed' })),
      newReferences: [{ folderId: ids.user, kind: 'task', value: '4351' }, { folderId: ids.claude, kind: 'task', value: '4352' }]
    })
  });
  sorter.start();
  await finished();
  // A session moved back to "Not sorted yet" by the user may be placed again
  assert.deepEqual(askedIds(claude.questions[0].prompt).sort(), ['back', 'new']);
  assert.match(claude.questions[0].prompt, /My project \(made by the user\)/);
  const library = read();
  const user = findFolder(library, ids.user);
  assert.deepEqual([user.name, user.description, user.references.length], ['My project', 'Written by me', 0]);
  assert.deepEqual(findFolder(library, ids.claude).references.map(({ value }) => value), ['4352']);
  assert.deepEqual(['mine', 'back', 'new'].map(id => [library.sessions[id].folderId, library.sessions[id].placedBy]), [
    [ids.user, 'user'], [ids.user, 'claude'], [ids.user, 'claude']
  ]);
});

test('a session placed by the user while Claude thinks stays where the user put it', t => {
  const cockpitDir = createTempDir(t, 'sorter-race-');
  const folderIds = changeLibrary(cockpitDir, library => [createFolder(library, { name: 'A' }).id, createFolder(library, { name: 'B' }).id]);
  changeLibrary(cockpitDir, library => moveSessions(library, ['s1'], folderIds[1]));
  const answer = { newFolders: [], placements: [{ sessionId: 's1', folderId: folderIds[0], newFolderKey: null, about: 'Claude' }], newReferences: [] };
  const result = changeLibrary(cockpitDir, library => applyPlacement(library, answer, { sessionIds: ['s1'], runId: 'r_1', now: NOW }));
  assert.deepEqual([result.placed, result.unusable, readLibrary(cockpitDir).sessions.s1.folderId], [0, 0, folderIds[1]]);
});

test('folders and files that Claude names are checked only by their form, never on disk', t => {
  const statSync = t.mock.method(fs, 'statSync');
  const stat = t.mock.method(fs.promises, 'stat');
  const missing = path.join(os.tmpdir(), 'surely-not-there', 'work');
  const references = readReferences([
    { kind: 'folder', value: missing }, { kind: 'file', value: path.join(missing, 'a.txt') },
    { kind: 'folder', value: '\\\\attacker\\share' }, { kind: 'folder', value: '//attacker/share' }, { kind: 'file', value: '\\\\attacker\\share\\a.txt' },
    { kind: 'folder', value: path.join('relative', 'work') }
  ], 'r_1');
  assert.deepEqual(references.map(({ kind, value, addedBy }) => [kind, value, addedBy]), [['folder', missing, 'claude'], ['file', path.join(missing, 'a.txt'), 'claude']]);
  assert.equal(statSync.mock.callCount() + stat.mock.callCount(), 0);
});

test('new folders are checked: names, parents, depth and loops', t => {
  const cockpitDir = createTempDir(t, 'sorter-folders-');
  const result = changeLibrary(cockpitDir, library => applyStructure(library, { folders: [
    { key: 'child', parentId: null, parentKey: 'top', name: 'Child', description: 'Made after its parent', references: [] },
    { key: 'top', parentId: null, parentKey: null, name: ' Top ', description: 'D', references: [] },
    { key: 'top', parentId: null, parentKey: null, name: 'Same key', description: '', references: [] },
    { key: 'noname', parentId: null, parentKey: null, name: '', description: '', references: [] },
    { key: 'two', parentId: 'f_x', parentKey: 'top', name: 'Two parents', description: '', references: [] },
    { key: 'a', parentId: null, parentKey: 'b', name: 'A', description: '', references: [] },
    { key: 'b', parentId: null, parentKey: 'a', name: 'B', description: '', references: [] }
  ] }, { runId: 'r_1', now: NOW }));
  const library = readLibrary(cockpitDir);
  assert.deepEqual(library.folders.map(({ name }) => name), ['Top', 'Child']);
  assert.equal(findFolder(library, library.folders[1].id).parentId, library.folders[0].id);
  assert.deepEqual([result.created, result.problems.length], [2, 5]);
  assert.deepEqual(applyStructure({ folders: [] }, null, {}), { created: 0, problems: ['Claude\'s proposal of folders was not in the expected form'] });
});

// ---------- cancel and undo ----------

test('a cancel stops after the current part, which is still saved', async t => {
  const sessions = [fakeSession('a', { day: 1 }), fakeSession('b', { day: 2 })];
  let release = () => {};
  const { sorter, claude, read, finished } = setUp(t, {
    sessions, partSize: 1,
    respond: question => new Promise(resolve => {
      release = () => resolve(placeByTitle(question, read));
    })
  });
  sorter.start();
  await waitFor(() => claude.questions.length === 1, 'the first question');
  assert.equal(sorter.cancel().isCancelling, true);
  assert.match(sorter.stateOf().text, /finishes the current part/);
  release();
  await finished();
  assert.equal(claude.questions.length, 1);
  assert.deepEqual(Object.keys(read().sessions), ['a']);
  assert.deepEqual([sorter.stateOf().isCancelling, read().runs[0].isCancelled], [false, true]);
});

test('a run can be undone: its placements, about lines, references and untouched folders go away', async t => {
  const sessions = [fakeSession('a'), fakeSession('b'), fakeSession('c'), fakeSession('d'), fakeSession('e')];
  const ids = {};
  const { cockpitDir, sorter, read, finished } = setUp(t, {
    sessions,
    beforeStart: cockpitDir => changeLibrary(cockpitDir, library => {
      ids.user = createFolder(library, { name: 'Mine' }).id;
      library.sessions.d = { folderId: null, placedBy: null, about: 'Written by me', aboutBy: 'user' };
    }),
    respond: question => ({
      newFolders: [
        { key: 'kept', parentId: null, parentKey: null, name: 'Kept', description: 'Claude', references: [] },
        { key: 'renamed', parentId: null, parentKey: null, name: 'Renamed later', description: 'Claude', references: [] },
        { key: 'gone', parentId: null, parentKey: null, name: 'Gone', description: 'Claude', references: [{ kind: 'task', value: '4351' }] },
        { key: 'done', parentId: null, parentKey: null, name: 'Marked done later', description: 'Claude', references: [] }
      ],
      placements: askedIds(question.prompt).map(sessionId => ({
        sessionId, folderId: sessionId === 'a' ? ids.user : null, newFolderKey: { a: null, b: 'kept', c: 'renamed', d: 'gone', e: 'done' }[sessionId], about: `About ${sessionId}`
      })),
      newReferences: []
    })
  });
  assert.throws(() => sorter.undoLast(), /no sort run/);
  sorter.start();
  assert.throws(() => sorter.undoLast(), /still sorting/);
  await finished();
  const afterRun = read();
  const folderNamed = name => afterRun.folders.find(folder => folder.name === name).id;
  // Since the run the user put a session of its own into "Kept", renamed another folder and marked one as done
  changeLibrary(cockpitDir, library => {
    moveSessions(library, ['own'], folderNamed('Kept'));
    changeFolder(library, folderNamed('Renamed later'), { name: 'Renamed by me' });
    changeFolder(library, folderNamed('Marked done later'), { done: true });
    moveSessions(library, ['b'], folderNamed('Kept'));
  });

  assert.deepEqual(sorter.undoLast(), { unplaced: 4, removedFolders: 1 });
  const library = read();
  assert.deepEqual(library.folders.map(({ name }) => name).sort(), ['Kept', 'Marked done later', 'Mine', 'Renamed by me']);
  assert.equal(library.sessions.a, undefined);
  assert.deepEqual([library.sessions.b.folderId, library.sessions.b.placedBy], [folderNamed('Kept'), 'user']);
  assert.deepEqual([library.sessions.d.about, library.sessions.d.aboutBy, library.sessions.d.folderId], ['Written by me', 'user', null]);
  assert.deepEqual([sorter.stateOf().canUndo, library.runs[0].undoneAt !== undefined], [false, true]);
  assert.throws(() => sorter.undoLast(), /no sort run/);
});

test('Claude sees done folders, and everything below them, only by their path and references', () => {
  const library = emptyLibrary();
  const area = createFolder(library, { name: 'RestApi', description: 'The server.' });
  const task = createFolder(library, { parentId: area.id, name: '4351 Job permissions', description: 'Finished work.' });
  const sub = createFolder(library, { parentId: task.id, name: 'Review fixes', description: 'Also finished.' });
  task.references.push({ id: 'r1', kind: 'task', value: '4351', repo: null });
  changeFolder(library, task.id, { done: true });
  const titles = new Map([[area.id, ['Area work']], [task.id, ['Old task work']], [sub.id, ['Old review']]]);
  const text = describeTree(library, titles);
  assert.match(text, new RegExp(`\\[${area.id}\\] RestApi \\(made by the user\\)\n  Why: The server\\.\n  1 session, for example: "Area work"`));
  assert.match(text, new RegExp(`\\[${task.id}\\] RestApi › 4351 Job permissions \\(made by the user, done\\)\n  References: task 4351\n\\[${sub.id}\\] RestApi › 4351 Job permissions › Review fixes \\(made by the user, done\\)$`));
  assert.doesNotMatch(text, /Finished work|Also finished|Old task work|Old review/);
});

test('a run that never finished because the app stopped is closed, so that it can be undone', async t => {
  const sessions = [fakeSession('a'), fakeSession('b')];
  const ids = {};
  const { sorter, read } = setUp(t, {
    sessions, respond: () => ({}),
    beforeStart: cockpitDir => changeLibrary(cockpitDir, library => {
      library.runs.push({ id: 'r_old', startedAt: NOW, finishedAt: null, placed: 0, createdFolders: 0, problem: null });
      const used = createFolder(library, { name: 'Used' });
      const empty = createFolder(library, { name: 'Empty' });
      [used, empty].forEach(folder => Object.assign(folder, { createdBy: 'claude', descriptionBy: 'claude', createdInRun: 'r_old' }));
      library.sessions.a = { folderId: used.id, placedBy: 'claude', placedAt: NOW, placedInRun: 'r_old', about: 'Claude', aboutBy: 'claude', describedInRun: 'r_old' };
      Object.assign(ids, { used: used.id, empty: empty.id });
    })
  });
  const [run] = read().runs;
  assert.deepEqual([run.problem, run.placed, run.createdFolders, typeof run.finishedAt], ['The app stopped during this sort.', 1, 1, 'string']);
  // Its empty folder is removed, as at the end of a run
  assert.deepEqual(read().folders.map(({ id }) => id), [ids.used]);
  assert.deepEqual([sorter.stateOf().canUndo, sorter.stateOf().lastRun.id], [true, 'r_old']);
  assert.deepEqual(sorter.undoLast(), { unplaced: 1, removedFolders: 1 });
  assert.deepEqual([read().folders, read().sessions], [[], {}]);
});

test('Claude writes the about line of one session again, but never over the user\'s', async t => {
  const sessions = [fakeSession('a'), fakeSession('b')];
  const { cockpitDir, sorter, claude } = setUp(t, { sessions, respond: () => ({ about: '  Checks   the login  ' }) });
  changeLibrary(cockpitDir, library => { library.sessions.b = { folderId: null, about: 'Mine', aboutBy: 'user' }; });
  assert.equal(await sorter.describeOne('a'), 'Checks the login');
  assert.match(claude.questions[0].prompt, /Session a\nTitle: Session a/);
  await assert.rejects(sorter.describeOne('b'), /wrote this about line yourself/);
  await assert.rejects(sorter.describeOne('gone'), /no transcript/);
});
