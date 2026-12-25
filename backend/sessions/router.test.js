// Run: node --test backend/sessions/router.test.js
// The whole /api/sessions over HTTP, with a fake Claude, the test runner of claude-runner and temporary folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const express = require('express');
const createSessionsRouter = require('./router');
const { readLibrary, changeLibrary } = require('./library');
const { startRunner, waitUntil } = require('../../claude-runner/testRunner');
const { createTempDir, fakeSession, createFakeClaude, waitFor, writeWorkspace } = require('./testSessions');

async function setUp(t, { withRunner = false, respond = () => ({ about: 'Checks the login' }), startRunner: startRunnerFake = async () => true } = {}) {
  const root = createTempDir(t, 'sessions-router-');
  const at = (...names) => path.join(root, ...names);
  const cockpitDir = at('cockpit');
  for (const folder of ['Desktop', 'Tools', 'Notes', 'cockpit']) fs.mkdirSync(at(folder));
  writeWorkspace(cockpitDir, 'ws', {
    config: { devops: { url: 'https://devops.example/Org/', tokenEnvironmentVariable: 'TEST_TOKEN' }, desktops: [{ number: 1, folder: at('Desktop') }], repos: [{ name: 'Api', repository: 'api-repo' }] },
    tasks: { 4351: { desktop: 1, sessions: ['s-desk'] } }
  });
  const sessions = [
    fakeSession('s-desk', { title: 'Fix 4351', titleNumbers: [4351], cwd: at('Desktop'), day: 3, isOpen: true, isWorking: true, isTurnFinished: false,
      worktrees: [{ folder: 'H:/wt/4351-api', branch: 'fix/4351' }], createdBranches: ['feature/4352'], pullRequestNumbers: [2960] }),
    fakeSession('s-tools', { title: 'Tools work', cwd: at('Tools'), day: 2 })
  ];
  const claude = createFakeClaude(respond);
  const messages = [];
  const opened = [];
  const runner = withRunner ? await startRunner(t, { folders: { root, cockpitDir, projectsDir: at('projects'), desktop: at('Desktop') } }) : null;
  const router = createSessionsRouter({
    cockpitDir, loadSessions: async () => ({ sessions, unreadable: 0, isOpenStateKnown: true }), loadQuery: claude.loadQuery,
    broadcast: message => messages.push(message), projectsDir: at('projects'), startRunner: startRunnerFake,
    runnerUrl: runner ? runner.url : 'http://127.0.0.1:9', helperScript: '/repo/backend/sessions/sessionText.js',
    openFolder: async value => { opened.push(value); return { ok: true }; },
    createDevops: devopsConfig => ({ getPullRequest: async id => ({ pullRequestId: id, repository: { name: 'api repo', project: { name: 'P' } }, url: devopsConfig.url }) })
  });
  const server = express().use(express.json()).use('/api/sessions', router).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  t.mock.method(console, 'error', () => {});
  const base = `http://127.0.0.1:${server.address().port}/api/sessions`;
  const send = async (method, url, body) => {
    const response = await fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return [response.status, await response.json()];
  };
  const ok = async (method, url, body) => {
    const [status, answer] = await send(method, url, body);
    assert.equal(status, 200, JSON.stringify(answer));
    return answer;
  };
  return { root, at, cockpitDir, sessions, claude, messages, opened, runner, base, send, ok, read: () => readLibrary(cockpitDir) };
}

// A folder reference as Claude adds it during a sort: it grants nothing until the user confirms it
function addClaudeReference(cockpitDir, folderId, value, extra = {}) {
  const id = `r_claude_${randomUUID().slice(0, 8)}`;
  changeLibrary(cockpitDir, library => {
    library.folders.find(folder => folder.id === folderId).references.push({ id, kind: 'folder', value, repo: null, label: null, isWorkFolder: false, addedBy: 'claude', ...extra });
  });
  return id;
}

const changedCount = messages => messages.filter(({ type }) => type === 'sessions-changed').length;

// ---------- reading ----------

test('the library lists all sessions with what the page shows of them', async t => {
  const { ok, base } = await setUp(t);
  const library = await ok('GET', '/library');
  assert.deepEqual(Object.keys(library).sort(), ['devops', 'folders', 'problem', 'sessions', 'sort', 'unsortedCount']);
  assert.deepEqual(library.sessions.map(({ id }) => id), ['s-desk', 's-tools']);
  assert.deepEqual(library.sessions[0], {
    id: 's-desk', title: 'Fix 4351', about: null, aboutBy: null, folderId: null, placedBy: null, placedInRun: null,
    cwd: library.sessions[0].cwd, startedAt: '2026-12-03T09:00:00.000Z', lastActivityAt: '2026-12-03T10:00:00.000Z',
    isOpen: true, isWorking: true, isWaiting: false, isTurnFinished: false,
    tasks: [4351], pullRequests: [2960], branches: ['fix/4351', 'feature/4352'], worktrees: [{ folder: 'H:/wt/4351-api', branch: 'fix/4351' }],
    linkedTask: { workspace: 'ws', key: '4351', desktop: 1 }
  });
  assert.equal(library.sessions[1].linkedTask, null);
  assert.equal(library.unsortedCount, 2);
  assert.deepEqual(library.devops, { workItemUrl: 'https://devops.example/Org/_workitems/edit/{id}', pullRequestUrl: `${base}/pull-requests/{id}` });
  assert.deepEqual([library.sort.isRunning, library.sort.canUndo, library.problem], [false, false, null]);

  const response = await fetch(`${base}/pull-requests/2960`, { redirect: 'manual' });
  assert.deepEqual([response.status, response.headers.get('location')], [302, 'https://devops.example/Org/P/_git/api%20repo/pullrequest/2960']);
  assert.equal((await fetch(`${base}/pull-requests/abc`, { redirect: 'manual' })).status, 404);
});

// ---------- changes and undo ----------

test('folders are created, renamed, moved and deleted, each with an undo, and every change is announced', async t => {
  const { ok, send, read, messages } = await setUp(t);
  const { folder: project, undo: createUndo } = await ok('POST', '/folders', { parentId: null, name: 'IdentLock', description: 'The product' });
  assert.match(createUndo, /^u_/);
  const { folder: area } = await ok('POST', '/folders', { parentId: project.id, name: 'RestApi' });
  const { undo: renameUndo } = await ok('PATCH', `/folders/${area.id}`, { name: 'Server' });
  assert.equal(read().folders.find(({ id }) => id === area.id).name, 'Server');
  assert.deepEqual(await ok('POST', '/undo', { undo: renameUndo }), { ok: true });
  assert.equal(read().folders.find(({ id }) => id === area.id).name, 'RestApi');
  assert.deepEqual(await send('POST', '/undo', { undo: renameUndo }), [409, { error: 'This change can no longer be undone.' }]);

  await ok('PATCH', `/folders/${area.id}`, { parentId: null });
  assert.deepEqual(await send('PATCH', `/folders/${project.id}`, { parentId: project.id }), [400, { error: 'A folder cannot go into itself or into one of its subfolders.' }]);
  assert.deepEqual(await send('POST', '/folders', { name: 'restapi' }), [400, { error: 'A folder named "restapi" is already there. Choose another name.' }]);
  const { undo: doneUndo } = await ok('PATCH', `/folders/${area.id}`, { done: true });
  assert.match(read().folders.find(({ id }) => id === area.id).doneAt, /^20/);
  assert.equal((await ok('GET', '/library')).folders.find(({ id }) => id === area.id).doneAt, read().folders.find(({ id }) => id === area.id).doneAt);
  await ok('POST', '/undo', { undo: doneUndo });
  assert.equal(read().folders.find(({ id }) => id === area.id).doneAt, null);
  assert.deepEqual(await send('PATCH', `/folders/${area.id}`, { done: 'yes' }), [400, { error: '"done" must be true or false.' }]);
  const { undo: deleteUndo } = await ok('DELETE', `/folders/${area.id}`);
  assert.equal(read().folders.length, 1);
  await ok('POST', '/undo', { undo: deleteUndo });
  assert.equal(read().folders.length, 2);

  // Something changed since: the undo of the creation would lose the session that is in the folder now
  await ok('POST', '/move', { sessionIds: ['s-tools'], folderId: project.id });
  assert.deepEqual(await send('POST', '/undo', { undo: createUndo }), [409, { error: 'This was changed again in the meantime, so it cannot be undone.' }]);
  assert.equal(changedCount(messages), 10);
});

test('references are recognised, one of them is the work folder, and the page can change and remove them', async t => {
  const { ok, send, read, at } = await setUp(t);
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  const { reference: task } = await ok('POST', `/folders/${folder.id}/references`, { value: '#4351', label: 'Main task' });
  assert.deepEqual([task.kind, task.value, task.label, task.addedBy, task.isWorkFolder], ['task', '4351', 'Main task', 'user', false]);
  const { reference: pr } = await ok('POST', `/folders/${folder.id}/references`, { value: 'https://devops.example/Org/P/_git/api-repo/pullrequest/2960' });
  assert.deepEqual([pr.kind, pr.value, pr.repo], ['pullRequest', '2960', 'Api']);
  const { reference: disk } = await ok('POST', `/folders/${folder.id}/references`, { value: at('Tools'), isWorkFolder: true });
  assert.deepEqual([disk.kind, disk.isWorkFolder], ['folder', true]);
  assert.deepEqual(await send('POST', `/folders/${folder.id}/references`, { value: at('missing') }), [400, { error: `${at('missing')} does not exist on this PC.` }]);
  assert.equal((await send('POST', '/folders/f_gone/references', { value: '1' }))[0], 400);

  const { reference: notes, undo } = await ok('POST', `/folders/${folder.id}/references`, { kind: 'folder', value: at('Notes') });
  await ok('PATCH', `/folders/${folder.id}/references/${notes.id}`, { isWorkFolder: true });
  assert.deepEqual(read().folders[0].references.filter(({ isWorkFolder }) => isWorkFolder).map(({ id }) => id), [notes.id]);
  await ok('DELETE', `/folders/${folder.id}/references/${task.id}`);
  assert.equal(read().folders[0].references.length, 3);
  assert.equal((await send('POST', '/undo', { undo }))[0], 409);
});

test('a folder where Claude may never work cannot be added, and a reference of Claude is confirmed instead of added twice', async t => {
  const { ok, send, read, at, cockpitDir } = await setUp(t);
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  const home = path.resolve(os.homedir());
  assert.deepEqual(await send('POST', `/folders/${folder.id}/references`, { value: home }), [400, { error: `${home} is your home folder. Claude may not work in all of it.` }]);
  assert.deepEqual(await send('POST', `/folders/${folder.id}/references`, { kind: 'folder', value: cockpitDir }), [400, { error: `${cockpitDir} is in the folder of this app's own data. Claude may not work there.` }]);
  assert.deepEqual(read().folders[0].references, []);

  // Adding the same folder again confirms Claude's reference, and the undo takes the confirmation back
  const notesId = addClaudeReference(cockpitDir, folder.id, at('Notes'));
  const { reference, undo } = await ok('POST', `/folders/${folder.id}/references`, { value: at('Notes') });
  assert.deepEqual([reference.id, reference.addedBy, read().folders[0].references.length], [notesId, 'user', 1]);
  assert.deepEqual(await send('POST', `/folders/${folder.id}/references`, { value: at('Notes') }), [400, { error: 'This folder already has this reference.' }]);
  await ok('POST', '/undo', { undo });
  assert.equal(read().folders[0].references[0].addedBy, 'claude');

  // "confirm" does the same for a reference of the list
  const { undo: confirmUndo } = await ok('PATCH', `/folders/${folder.id}/references/${notesId}`, { confirm: true });
  assert.equal(read().folders[0].references[0].addedBy, 'user');
  await ok('POST', '/undo', { undo: confirmUndo });
  assert.equal(read().folders[0].references[0].addedBy, 'claude');
  assert.deepEqual(await send('PATCH', `/folders/${folder.id}/references/${notesId}`, { confirm: 'yes' }), [400, { error: '"confirm" must be true or false.' }]);
  // A hand-edited reference to the home folder is not confirmed
  const homeId = addClaudeReference(cockpitDir, folder.id, home);
  assert.deepEqual(await send('PATCH', `/folders/${folder.id}/references/${homeId}`, { confirm: true }), [400, { error: `${home} is your home folder. Claude may not work in all of it.` }]);
  assert.equal(read().folders[0].references.find(({ id }) => id === homeId).addedBy, 'claude');
});

test('sessions are moved and described by the user, and Claude can describe one again', async t => {
  const { ok, send, read, claude } = await setUp(t);
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  const { undo } = await ok('POST', '/move', { sessionIds: ['s-tools', 's-desk'], folderId: folder.id });
  assert.equal((await ok('GET', '/library')).unsortedCount, 0);
  await ok('POST', '/undo', { undo });
  assert.equal((await ok('GET', '/library')).unsortedCount, 2);
  assert.deepEqual(await send('POST', '/move', { sessionIds: 'x', folderId: null }), [400, { error: '"sessionIds" must list at least one session.' }]);

  const described = await ok('POST', '/sessions/s-tools/describe');
  assert.equal(described.about, 'Checks the login');
  assert.equal(claude.questions.length, 1);
  await ok('PATCH', '/sessions/s-tools', { about: 'My own words' });
  assert.deepEqual([read().sessions['s-tools'].about, read().sessions['s-tools'].aboutBy], ['My own words', 'user']);
  assert.deepEqual(await send('POST', '/sessions/s-tools/describe'), [409, { error: 'You wrote this about line yourself, so Claude does not change it. Clear it first.' }]);
});

// ---------- sorting ----------

test('sorting runs in the background, reports its progress and can be undone', async t => {
  const { ok, send, messages, read } = await setUp(t, {
    respond: () => ({ newFolders: [{ key: 'k', parentId: null, parentKey: null, name: 'Work', description: 'All of it.', references: [] }],
      placements: [{ sessionId: 's-desk', folderId: null, newFolderKey: 'k', about: 'Fixes it' }, { sessionId: 's-tools', folderId: null, newFolderKey: 'k', about: 'Tools' }],
      newReferences: [] })
  });
  const started = await ok('POST', '/sort');
  assert.equal(started.isRunning, true);
  await waitFor(() => messages.some(message => message.type === 'sessions-sort-progress' && !message.isRunning), 'the end of the sort');
  const state = await ok('GET', '/sort');
  assert.deepEqual([state.placed, state.createdFolders, state.canUndo], [2, 1, true]);
  assert.equal((await ok('GET', '/library')).unsortedCount, 0);
  assert.deepEqual(await ok('POST', '/sort/cancel'), { ...state, text: null });
  const undone = await ok('POST', '/sort/undo');
  assert.deepEqual([undone.unplaced, undone.removedFolders, undone.sort.canUndo], [2, 1, false]);
  assert.deepEqual(read().folders, []);
  assert.deepEqual(await send('POST', '/sort/undo'), [409, { error: 'There is no sort run that could be undone.' }]);
});

// ---------- folders on disk ----------

test('the folder browser lists drives or / and home, known folders, and the entries of a folder', async t => {
  const { ok, send, at, opened } = await setUp(t);
  fs.mkdirSync(at('Tools', 'node_modules'));
  fs.mkdirSync(at('Tools', 'src'));
  fs.mkdirSync(at('Tools', '.git'));
  fs.writeFileSync(at('Tools', 'readme.md'), 'x');
  const start = await ok('GET', '/browse');
  assert.deepEqual([start.path, start.parent, start.entries], [null, null, []]);
  assert.ok(start.roots.length >= 1);
  if (process.platform === 'win32') assert.ok(start.roots.some(root => root.name === `${at().slice(0, 2).toUpperCase()}`));
  else assert.deepEqual(start.roots.map(({ path: rootPath }) => rootPath), ['/', require('node:os').homedir()]);
  assert.deepEqual(start.known.map(({ path: known }) => known), [at('Desktop'), at('Tools')]);

  const folders = await ok('GET', `/browse?path=${encodeURIComponent(at('Tools'))}`);
  assert.deepEqual([folders.path, folders.parent], [at('Tools'), at()]);
  assert.deepEqual(folders.entries.map(({ name, isFolder }) => [name, isFolder]), [['src', true], ['.git', true], ['node_modules', true]]);
  const withFiles = await ok('GET', `/browse?path=${encodeURIComponent(at('Tools'))}&files=1`);
  assert.deepEqual(withFiles.entries.map(({ name }) => name), ['src', 'readme.md', '.git', 'node_modules']);
  assert.equal(withFiles.entries[1].path, at('Tools', 'readme.md'));
  assert.equal((await send('GET', `/browse?path=${encodeURIComponent(at('missing'))}`))[0], 400);
  assert.equal((await send('GET', '/browse?path=relative'))[0], 400);

  assert.deepEqual(await ok('POST', '/open-folder', { path: at('Tools') }), { ok: true });
  assert.deepEqual(opened, [at('Tools')]);
});

// ---------- new sessions ----------

test('the context of a folder says what Claude gets and where it works', async t => {
  const { ok, send, at } = await setUp(t);
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  await ok('POST', '/move', { sessionIds: ['s-tools'], folderId: folder.id });
  const context = await ok('POST', '/context', { folderId: folder.id, references: [{ kind: 'session', value: 's-desk' }] });
  assert.deepEqual([context.cwd, context.cwdSource, context.additionalDirectories], [at('Tools'), 'newestSession', []]);
  assert.match(context.text, /^<session-library-context>\nYou work in the folder "Tools"/);
  assert.match(context.text, /Sessions and folders the user added:\n- Session 2026-12-03 "Fix 4351" \(id s-desk\)/);
  assert.match(context.text, /node "\/repo\/backend\/sessions\/sessionText\.js" --library/);
  assert.equal((await send('POST', '/context', { folderId: 'f_gone' }))[0], 400);
});

test('the context names the folders that the start would open to Claude, and those it never may', async t => {
  const { ok, send, at, cockpitDir } = await setUp(t);
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  await ok('POST', '/move', { sessionIds: ['s-tools'], folderId: folder.id });
  const contextOf = body => ok('POST', '/context', { folderId: folder.id, references: [], ...body });

  // The suggested work folder, a folder the user added, and a desktop folder that the runner allows already
  const suggested = await contextOf({ references: [{ kind: 'folder', value: at('Notes') }, { kind: 'folder', value: at('Desktop') }] });
  assert.equal(suggested.cwd, at('Tools'));
  assert.deepEqual(suggested.grants, [{ path: at('Tools'), isWorkFolder: true }, { path: at('Notes'), isWorkFolder: false }]);
  assert.deepEqual(suggested.refused, []);

  // Once confirmed, the suggested work folder is no longer a grant
  const toolsId = (await ok('POST', `/folders/${folder.id}/references`, { value: at('Tools'), isWorkFolder: true })).reference.id;
  assert.deepEqual((await contextOf({})).grants, []);

  // Another chosen work folder keeps the suggested one as an additional folder, which is allowed already
  const chosen = await contextOf({ cwd: at('Notes') });
  assert.deepEqual([chosen.cwd, chosen.additionalDirectories], [at('Tools'), [at('Tools')]]);
  assert.deepEqual(chosen.grants, [{ path: at('Notes'), isWorkFolder: true }]);
  // Left out by the user, it is not given at all
  assert.deepEqual((await contextOf({ cwd: at('Notes'), leaveOut: { referenceIds: [toolsId] } })).additionalDirectories, []);

  // Folders where Claude may never work are listed with the reason
  const home = path.resolve(os.homedir());
  const refused = await contextOf({ cwd: cockpitDir, references: [{ kind: 'folder', value: home }] });
  assert.deepEqual(refused.grants, [{ path: cockpitDir, isWorkFolder: true }, { path: home, isWorkFolder: false }]);
  assert.deepEqual(refused.refused, [
    { path: cockpitDir, reason: `${cockpitDir} is in the folder of this app's own data. Claude may not work there.` },
    { path: home, reason: `${home} is your home folder. Claude may not work in all of it.` }
  ]);
  // A chosen folder that does not exist is not a grant; the start says what is wrong with it
  assert.deepEqual((await contextOf({ cwd: at('missing') })).grants, []);
  assert.deepEqual(await send('POST', '/context', { folderId: folder.id, cwd: 5 }), [400, { error: '"cwd" must be the path of a folder.' }]);
});

test('a new session gets the context, is placed in its folder, and the folders the user started it in are confirmed', async t => {
  const { ok, send, at, read, runner } = await setUp(t, { withRunner: true });
  const { folder } = await ok('POST', '/folders', { name: 'Tools' });
  await ok('POST', '/move', { sessionIds: ['s-tools'], folderId: folder.id });

  // The runner refuses a folder outside the workspaces until the user starts a session there from the library
  assert.equal((await runner.startSession({ cwd: at('Tools') })).status, 403);
  const body = { folderId: folder.id, prompt: 'Add a button\nand more', cwd: at('Tools'), additionalDirectories: [at('Notes')], references: [] };
  // Not without the user's confirmation in the form
  assert.deepEqual(await send('POST', '/start', { ...body, clientId: randomUUID() }), [400, {
    error: `Claude may not work in ${at('Tools')}, ${at('Notes')} yet. Confirm it in the form first.`
  }]);
  assert.deepEqual(await send('POST', '/start', { ...body, allowFolders: 'yes', clientId: randomUUID() }), [400, {
    error: `Claude may not work in ${at('Tools')}, ${at('Notes')} yet. Confirm it in the form first.`
  }]);
  assert.deepEqual(read().folders[0].references, []);
  const started = await ok('POST', '/start', { ...body, allowFolders: true, clientId: randomUUID() });
  assert.deepEqual([started.cwd, started.title], [at('Tools'), 'Add a button']);
  const claude = await runner.claude.waitForProcess(1);
  await waitUntil(() => claude.prompts.length === 1, 'the prompt');
  const text = claude.prompts[0].message.content[0].text;
  assert.match(text, /^<session-library-context>\nYou work in the folder "Tools"[\s\S]*<\/session-library-context>\n\nAdd a button\nand more$/);
  assert.deepEqual([claude.options.cwd, claude.options.additionalDirectories], [at('Tools'), [at('Notes')]]);

  const library = read();
  assert.deepEqual([library.sessions[started.sessionId].folderId, library.sessions[started.sessionId].placedBy], [folder.id, 'user']);
  assert.deepEqual(library.folders[0].references.map(({ value, isWorkFolder, addedBy }) => [value, isWorkFolder, addedBy]), [
    [at('Tools'), true, 'user'], [at('Notes'), false, 'user']
  ]);

  // With a work folder of its own, another folder is not confirmed silently
  assert.deepEqual(await send('POST', '/start', { folderId: folder.id, prompt: 'x', cwd: at('Notes'), clientId: randomUUID() }), [400, {
    error: `Claude may not work in ${at('Notes')} yet. Make it the work folder of this folder first ("New sessions start here"), or start in ${at('Tools')}.`
  }]);
  assert.deepEqual(await send('POST', '/start', { folderId: folder.id, prompt: 'x', cwd: at('cockpit'), allowFolders: true, clientId: randomUUID() }), [400, {
    error: `${at('cockpit')} is in the folder of this app's own data. Claude may not work there.`
  }]);
  // Outside a library folder there is nowhere to add a folder to
  assert.deepEqual(await send('POST', '/start', { folderId: null, prompt: 'x', cwd: at('Notes'), allowFolders: true, clientId: randomUUID() }), [400, {
    error: 'Claude may not work in these folders yet. Start the session from a folder of the library, so that they are added to it.'
  }]);
  assert.equal((await send('POST', '/start', { folderId: null, prompt: 'x', cwd: at('cockpit'), clientId: randomUUID() }))[0], 400);
  assert.equal((await send('POST', '/start', { folderId: folder.id, prompt: ' ', cwd: at('Tools'), clientId: randomUUID() }))[0], 400);
  assert.equal((await send('POST', '/start', { folderId: folder.id, prompt: 'x', cwd: at('missing'), clientId: randomUUID() }))[0], 400);
  // A desktop folder needs no confirmation
  const onDesktop = await ok('POST', '/start', { folderId: null, prompt: 'On the desktop', cwd: at('Desktop'), clientId: randomUUID() });
  assert.equal(read().sessions[onDesktop.sessionId], undefined);
});

test('a start that fails takes back exactly the folders it added or confirmed', async t => {
  for (const [name, startRunner] of [['the runner does not start', async () => false], ['the runner does not answer', async () => true]]) {
    const { ok, send, at, read, cockpitDir, messages } = await setUp(t, { startRunner });
    const { folder } = await ok('POST', '/folders', { name: 'Tools' });
    await ok('POST', `/folders/${folder.id}/references`, { value: '4351' });
    addClaudeReference(cockpitDir, folder.id, at('Tools'));
    addClaudeReference(cockpitDir, folder.id, at('Desktop'), { isWorkFolder: true });
    const before = read().folders[0].references;
    const announced = changedCount(messages);
    const [status] = await send('POST', '/start', {
      folderId: folder.id, prompt: 'x', cwd: at('Tools'), additionalDirectories: [at('Notes')], allowFolders: true, clientId: randomUUID()
    });
    assert.equal(status, 500, name);
    assert.deepEqual(read().folders[0].references, before, name);
    // Once for adding them, once for taking them back
    assert.equal(changedCount(messages), announced + 2, name);
  }
});
