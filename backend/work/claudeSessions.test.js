// Run: node --test backend/work/claudeSessions.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSessionSource, createTranscriptReader, findCreatedWorktrees, findCreatedBranches, parseAgents, readPrompt } = require('./claudeSessions');

const FOLDER = 'C:/work/Api';
const at = (minute, second = 0) => `2026-01-01T10:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}.000Z`;
const base = { isSidechain: false, cwd: 'C:\\work\\Api', gitBranch: 'HEAD' };

const prompt = (minute, content, extra = {}) => ({ parentUuid: null, ...base, type: 'user', message: { role: 'user', content }, timestamp: at(minute), ...extra });
const toolResult = (minute, content) => prompt(minute, [{ type: 'tool_result', tool_use_id: 't', content }]);
const request = (id, minute) => ({ type: 'api-request', id, timestamp: at(minute), querySource: 'main' });
const compaction = (minute, postTokens) => ({ parentUuid: null, ...base, type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens }, timestamp: at(minute) });

function answer(id, minute, { text = 'Done.', read = 0, hour = 0, fiveMinutes = 0, output = 10, content, model = 'some-model', stop = 'end_turn', ...extra } = {}) {
  const usage = {
    input_tokens: 1, cache_read_input_tokens: read, cache_creation_input_tokens: hour + fiveMinutes, output_tokens: output,
    cache_creation: { ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: fiveMinutes }
  };
  return { parentUuid: 'p', ...base, message: { model, id, role: 'assistant', content: content || [{ type: 'text', text }], stop_reason: stop, usage }, type: 'assistant', timestamp: at(minute), ...extra };
}
const toolUse = (id, minute, name, input) => answer(id, minute, { content: [{ type: 'tool_use', name, input }], stop: 'tool_use' });

const toLines = entries => entries.map(entry => `${JSON.stringify(entry)}\n`).join('');

function setUp(t, { project = 'C--work-Api' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'transcripts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, project);
  fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, 'one.jsonl');
  const readSessions = createTranscriptReader(root);
  return {
    root, folder, filePath,
    write: (...entries) => fs.writeFileSync(filePath, toLines(entries)),
    append: (...entries) => fs.appendFileSync(filePath, toLines(entries)),
    readAll: async () => (await readSessions([FOLDER])).sessions,
    readOne: async () => (await readSessions([FOLDER])).sessions[0]
  };
}

test('a session has its title, size, last answer and last activity', async t => {
  const files = setUp(t);
  files.write(
    prompt(0, 'Please   fix\nthe thing'),
    answer('a', 1, { text: 'First', read: 5 }),
    answer('b', 2, { text: 'Part one', read: 195774, hour: 603, output: 1238 }),
    answer('b', 3, { text: 'Part two', read: 195774, hour: 603, output: 1238 })
  );
  const session = await files.readOne();
  assert.deepEqual([session.id, session.title, session.tokens, session.lastAnswer, session.lastActivityAt, session.isTurnFinished],
    ['one', 'Please fix the thing', 195774 + 603 + 1 + 1238, 'Part one\n\nPart two', at(3), true]);

  files.append({ type: 'ai-title', aiTitle: 'Generated' });
  assert.equal((await files.readOne()).title, 'Generated');
  files.append({ type: 'custom-title', customTitle: 'Mine' }, { type: 'ai-title', aiTitle: 'Generated later' });
  assert.equal((await files.readOne()).title, 'Mine');
});

test('the time of the last real work is known, and answers, reading and status reports are not work', async t => {
  const files = setUp(t);
  files.write(
    prompt(0, 'Go'), toolUse('a', 1, 'Edit', { file_path: 'C:/work/Api/a.js' }), toolUse('b', 2, 'Read', {}),
    toolUse('c', 3, 'Bash', { command: 'node C:/tools/taskStatus.js --now x' }), answer('d', 4)
  );
  assert.equal((await files.readOne()).lastWorkAt, at(1));
});

test('a long answer is shortened', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), answer('a', 1, { text: 'x'.repeat(1000) }));
  assert.equal((await files.readOne()).lastAnswer.length, 400);
});

test('the last question is one short line, with pasted text only named', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'First'), answer('a', 1));
  const pasted = 'I also dont get these:\n\n<pasted_content id="9">\nOpen in a terminal\nHide the chat\n</pasted_content id="9">\n\n ... can they go?';
  files.append(prompt(2, [{ type: 'text', text: pasted }, { type: 'text', text: '<system-reminder>The IDE has a file open</system-reminder>' }]), answer('b', 3));
  // Claude Code's own lines and an interruption are not questions
  files.append(prompt(4, '[Request interrupted by user]'), prompt(4, '<task-notification>Done</task-notification>'), prompt(5, 'Meta', { isMeta: true }));
  const session = await files.readOne();
  assert.deepEqual([session.lastQuestion, session.lastQuestionAt], ['I also dont get these: [pasted text] ... can they go?', at(2)]);

  files.append(prompt(6, '<command-name>/task-flow</command-name><command-args>4411</command-args>'));
  assert.equal((await files.readOne()).lastQuestion, '/task-flow 4411');
  files.append(prompt(7, `Long\n\n${'z'.repeat(400)}`));
  const long = (await files.readOne()).lastQuestion;
  assert.deepEqual([long.length, long.startsWith('Long z'), long.endsWith('…')], [300, true, true]);
});

test('subagents, error messages and unknown lines change nothing', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), answer('a', 1, { read: 100 }));
  const before = await files.readOne();
  files.append(
    answer('side', 5, { read: 9000, isSidechain: true }),
    answer('error', 6, { text: 'API error', model: '<synthetic>', read: 0 }),
    { type: 'something-new', timestamp: at(7), value: 1 },
    { noType: true }
  );
  fs.appendFileSync(files.filePath, 'not json\n[1]\nnull\n');
  assert.deepEqual(await files.readOne(), before);
});

test('the cache lives from the start of the last request, for one hour or for five minutes', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), request('r1', 1), answer('a', 3, { hour: 50, requestRef: 'r1' }), answer('a', 4, { hour: 50, requestRef: 'r1' }));
  assert.equal((await files.readOne()).cacheWarmUntil, '2026-01-01T11:01:00.000Z');

  files.append(request('r2', 10), answer('b', 12, { fiveMinutes: 50, requestRef: 'r2' }));
  assert.equal((await files.readOne()).cacheWarmUntil, at(15));

  // An answer that only reads the cache keeps it alive for as long as before
  files.append(request('r3', 14), answer('c', 15, { read: 60, requestRef: 'r3' }));
  assert.equal((await files.readOne()).cacheWarmUntil, at(19));
});

test('without a known request, the cache lives from the message before the answer', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), toolUse('a', 2, 'Bash', { command: 'ls' }), toolResult(5, 'files'), answer('b', 8, { fiveMinutes: 50 }), answer('b', 9, { fiveMinutes: 50 }));
  assert.equal((await files.readOne()).cacheWarmUntil, at(10));
});

test('a session that never used the cache has no end of the cache', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), answer('a', 1));
  assert.equal((await files.readOne()).cacheWarmUntil, null);
});

test('after a compaction the size is estimated until the next answer, and the old cache is useless', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), answer('a', 1, { read: 59999, hour: 1000 }), answer('b', 2, { read: 400000, hour: 100 }), compaction(3, 20000),
    prompt(3, 'Summary of #1001 and #1002', { isCompactSummary: true }), answer('b', 2, { read: 400000, hour: 100 }));
  const compacted = await files.readOne();
  // The first request of the session shows how much is sent besides the conversation
  assert.deepEqual([compacted.tokens, compacted.cacheWarmUntil, compacted.lastActivityAt], [20000 + 61000, null, at(2)]);
  assert.equal(compacted.numberCounts.size, 0);

  files.append(prompt(5, 'Continue'), answer('c', 6, { read: 70000, hour: 30 }));
  const continued = await files.readOne();
  assert.deepEqual([continued.tokens, continued.cacheWarmUntil], [70000 + 30 + 1 + 10, '2026-01-01T11:05:00.000Z']);
});

test('a growing file is read only from where the last read ended', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Fix #1001'), answer('a', 1, { text: '#1001 is open' }));
  assert.equal((await files.readOne()).numberCounts.get(1001), 2);
  assert.equal((await files.readOne()).numberCounts.get(1001), 2);

  files.append(answer('b', 2, { text: '#1001 is fixed' }));
  const [first, second] = await Promise.all([files.readOne(), files.readOne()]);
  assert.deepEqual([first.numberCounts.get(1001), second.numberCounts.get(1001)], [3, 3]);
});

test('a half-written last line is read when it is complete', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), answer('a', 1, { text: 'Old' }));
  const line = Buffer.from(toLines([answer('b', 2, { text: 'Nové ďalšie' })]));
  const middleOfLetter = line.indexOf(Buffer.from('é')) + 1;
  fs.appendFileSync(files.filePath, line.subarray(0, middleOfLetter));
  assert.equal((await files.readOne()).lastAnswer, 'Old');
  fs.appendFileSync(files.filePath, line.subarray(middleOfLetter));
  assert.equal((await files.readOne()).lastAnswer, 'Nové ďalšie');
});

test('a line larger than one read block stays whole', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'), toolResult(1, 'é'.repeat(1500000)), answer('a', 2, { text: 'After the big one' }));
  assert.equal((await files.readOne()).lastAnswer, 'After the big one');
});

test('a file replaced by a smaller one is read again from the start', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'A long first prompt about #1001'), answer('a', 1), answer('b', 2));
  await files.readOne();
  files.write(prompt(3, 'New #1002'));
  const session = await files.readOne();
  assert.deepEqual([session.title, [...session.numberCounts.keys()], session.lastAnswer], ['New #1002', [1002], '']);
});

test('a deleted file disappears, and a session without any prompt is not listed', async t => {
  const files = setUp(t);
  files.write(prompt(0, '<command-name>/clear</command-name><command-args></command-args>'));
  assert.deepEqual(await files.readAll(), []);
  files.append(prompt(1, 'Go'));
  assert.equal((await files.readAll()).length, 1);
  fs.rmSync(files.filePath);
  assert.deepEqual(await files.readAll(), []);
});

test('only projects of the given folders are read, without the transcripts of subagents', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'));
  for (const [project, name] of [['C--work-Api2', 'other'], ['C--work-Api-sub', 'inside'], [path.join('C--work-Api', 'one', 'subagents'), 'agent-1']]) {
    fs.mkdirSync(path.join(files.root, project), { recursive: true });
    fs.writeFileSync(path.join(files.root, project, `${name}.jsonl`), toLines([prompt(0, 'Go')]));
  }
  assert.deepEqual((await files.readAll()).map(session => session.id).sort(), ['inside', 'one']);
});

test('a missing projects folder means no sessions', async () => {
  assert.deepEqual(await createTranscriptReader(path.join(os.tmpdir(), 'does-not-exist-1'))([FOLDER]), { sessions: [], unreadable: 0 });
});

test('numbers in tool results are not counted, numbers in prompts, answers and commands are', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'See #1001'), toolUse('a', 1, 'Bash', { command: 'git log fix/1002' }), toolResult(2, 'list: 1003 1004 1005'), answer('b', 3, { text: '#1001 #1001' }));
  const session = await files.readOne();
  assert.deepEqual([[...session.numberCounts], session.textCount], [[[1001, 2], [1002, 1]], 3]);
});

test('the session remembers created copies and branches, and where it changed files', async t => {
  const files = setUp(t);
  files.write(
    prompt(0, 'Go'),
    toolUse('a', 1, 'Bash', { command: 'git -C /c/work/Api/Main worktree add -b "fix/#1001-x" H:/wt/1001-api origin/dev 2>&1 | tail -2; git -C H:/wt/web switch -c feature/1002' }),
    toolUse('b', 2, 'Edit', { file_path: 'H:\\wt\\1001-api\\src\\a.cs', old_string: 'x', new_string: 'y' }),
    toolUse('c', 3, 'Read', { file_path: 'C:\\work\\Other\\b.cs' }),
    toolUse('d', 4, 'Bash', { command: 'cat C:/work/Other/c.cs' })
  );
  const session = await files.readOne();
  assert.deepEqual(session.worktrees, [{ folder: 'H:/wt/1001-api', branch: 'fix/#1001-x' }]);
  assert.deepEqual(session.createdBranches, ['feature/1002']);
  assert.deepEqual(session.workFolders, ['h:/wt/1001-api', 'c:/work/api/main', 'h:/wt/web', 'h:/wt/1001-api/src/a.cs']);
});

test('worktree commands are understood in all their forms', () => {
  assert.deepEqual(findCreatedWorktrees('git worktree add --no-track -b "fix/1001" "H:/my wt/a" origin/dev && ls'), [{ folder: 'H:/my wt/a', branch: 'fix/1001' }]);
  assert.deepEqual(findCreatedWorktrees('git worktree add --detach H:/wt/a origin/fix/1001'), [{ folder: 'H:/wt/a', branch: null }]);
  assert.deepEqual(findCreatedWorktrees('git worktree add H:/wt/a fix/1001\ngit worktree add H:/wt/b'), [{ folder: 'H:/wt/a', branch: 'fix/1001' }, { folder: 'H:/wt/b', branch: null }]);
  assert.deepEqual(findCreatedWorktrees('git worktree list'), []);
  assert.deepEqual(findCreatedBranches('git checkout -b fix/1001 origin/dev; git switch main; git status --short --branch'), ['fix/1001']);
});

test('a prompt is only what the user typed', () => {
  assert.equal(readPrompt('<command-name>/clear</command-name><command-args></command-args>'), '');
  assert.equal(readPrompt('<command-name>/review</command-name>\n<command-args>PR 5</command-args>'), '/review PR 5');
  assert.equal(readPrompt([{ type: 'text', text: '<ide_opened_file>The user opened 1001.js</ide_opened_file>' }, { type: 'text', text: 'Fix it' }, { type: 'image' }]), 'Fix it');
  assert.equal(readPrompt('<pasted_content id="1">table</pasted_content> explain'), 'table explain');
  assert.equal(readPrompt('<task-notification>\n<task-id>1001</task-id>\n</task-notification>'), '');
  assert.equal(readPrompt('[Request interrupted by user]'), '');
  // The background of a library folder from the Sessions page names other sessions and their tasks
  assert.equal(readPrompt('<session-library-context>\n- "Fix #4279" (id a)\n</session-library-context>\n\nCheck #4351'), 'Check #4351');
  assert.equal(readPrompt(undefined), '');
});

test('only sessions with a process are open', () => {
  const agents = parseAgents(JSON.stringify([
    { pid: 1, sessionId: 'a', status: 'busy' }, { pid: 2, sessionId: 'b', status: 'waiting' }, { sessionId: 'c', kind: 'background', state: 'blocked' },
    { pid: 3, sessionId: 'a', status: 'idle' }
  ]));
  assert.deepEqual([...agents], [['a', { isBusy: true, isWaiting: false, pids: [1, 3] }], ['b', { isBusy: false, isWaiting: true, pids: [2] }]]);
});

test('an error of the API stops a session until somebody writes or Claude answers again', async t => {
  const files = setUp(t);
  const stoppedAt = async lines => {
    files.write(...lines);
    const { sessions: [session] } = await createTranscriptReader(files.root)([FOLDER]);
    return session.stoppedAt;
  };
  const limit = answer('e', 3, { text: 'You have hit your limit', model: '<synthetic>', stop: 'stop_sequence', isApiErrorMessage: true });
  const start = [prompt(1, 'Fix it'), answer('a', 2), limit];
  assert.equal(await stoppedAt(start), at(3));
  assert.equal(await stoppedAt([...start, prompt(4, '<task-notification>A task ended</task-notification>')]), at(3));
  assert.equal(await stoppedAt([...start, prompt(4, 'Go on')]), null);
  assert.equal(await stoppedAt([...start, answer('b', 4)]), null);
});

test('a busy session works only when its turn or one of its subagents still runs', async t => {
  const files = setUp(t);
  const now = Date.now();
  const load = openSessions => createSessionSource({ projectsDir: files.root, findOpenSessions: async () => openSessions, now: () => now })([FOLDER]);
  const stateOf = async openSessions => {
    const { sessions: [session], isOpenStateKnown } = await load(openSessions);
    return [session.isOpen, session.isWorking, isOpenStateKnown];
  };
  const busy = new Map([['one', { isBusy: true }]]);

  files.write(prompt(0, 'Go'));
  assert.deepEqual(await stateOf(busy), [true, true, true]);
  assert.deepEqual(await stateOf(new Map([['one', { isBusy: false }]])), [true, false, true]);
  assert.deepEqual(await stateOf(new Map()), [false, false, true]);
  assert.deepEqual(await stateOf(null), [false, false, false]);

  files.append(answer('a', 1));
  assert.deepEqual(await stateOf(busy), [true, false, true]);

  const subagent = path.join(files.folder, 'one', 'subagents', 'agent-1.jsonl');
  fs.mkdirSync(path.dirname(subagent), { recursive: true });
  fs.writeFileSync(subagent, '');
  assert.deepEqual(await stateOf(busy), [true, true, true]);
  fs.utimesSync(subagent, now / 1000 - 3600, now / 1000 - 3600);
  assert.deepEqual(await stateOf(busy), [true, false, true]);
});

test('without folders the transcripts of all project folders are read', async t => {
  const files = setUp(t);
  files.write(prompt(0, 'Go'));
  fs.mkdirSync(path.join(files.root, 'H--other-place'), { recursive: true });
  fs.writeFileSync(path.join(files.root, 'H--other-place', 'two.jsonl'), toLines([prompt(1, 'Elsewhere')]));
  const { sessions } = await createTranscriptReader(files.root)(null);
  assert.deepEqual(sessions.map(session => session.id).sort(), ['one', 'two']);
});

test('a session keeps its first five prompts, short and without repeats, and when it started', async t => {
  const files = setUp(t);
  files.write(
    { type: 'file-history-snapshot', snapshot: {} },
    prompt(1, 'First  one'), answer('a', 2), prompt(3, 'First one'), prompt(4, 'x'.repeat(300)),
    prompt(5, 'Three'), prompt(6, 'Four'), prompt(7, 'Five'), prompt(8, 'Six')
  );
  const session = await files.readOne();
  assert.equal(session.startedAt, at(1));
  assert.deepEqual(session.prompts.map(text => text.length), [9, 200, 5, 4, 4]);
  assert.ok(session.prompts[1].endsWith('…'));
});
