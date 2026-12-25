// Run: node --test backend/sessions/sessionText.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { readTranscriptText, formatTranscript, findTranscript } = require('./transcriptText');
const { formatLibrary, readArguments } = require('./sessionText');
const { changeLibrary, emptyLibrary } = require('./library');
const { createFolder, moveSessions } = require('./libraryChanges');
const { createTempDir, fakeSession } = require('./testSessions');

const ID = '1f3a9c2e-0000-4000-8000-000000000001';
const at = minute => `2026-12-22T10:${String(minute).padStart(2, '0')}:00.000Z`;
const base = { isSidechain: false, cwd: path.join('work', 'Api'), sessionId: ID };
const prompt = (minute, content, extra = {}) => ({ ...base, type: 'user', message: { role: 'user', content }, timestamp: at(minute), ...extra });
const answer = (id, minute, content) => ({ ...base, type: 'assistant', message: { id, model: 'some-model', role: 'assistant', content, stop_reason: 'end_turn' }, timestamp: at(minute) });

function writeTranscript(projectsDir, entries, id = ID, project = 'C--work-Api') {
  const filePath = path.join(projectsDir, project, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
  return filePath;
}

const CONVERSATION = [
  { type: 'file-history-snapshot', snapshot: {} },
  prompt(0, [{ type: 'text', text: 'Why does the job list miss cases?' }, { type: 'text', text: '<system-reminder>The IDE has a file open</system-reminder>' }]),
  answer('a', 1, [{ type: 'text', text: 'Let me look.' }]),
  answer('a', 1, [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'secret-tool --run' } }]),
  prompt(2, [{ type: 'tool_result', tool_use_id: 't1', content: 'TOOL OUTPUT 12345' }]),
  answer('b', 3, [{ type: 'text', text: 'The filter uses the wrong workspace.' }]),
  answer('b', 3, [{ type: 'text', text: 'I will fix it.' }]),
  answer('side', 4, [{ type: 'text', text: 'A subagent talks' }]),
  prompt(5, 'Meta line', { isMeta: true }),
  prompt(6, '<command-name>/review</command-name><command-args>PR 5</command-args>'),
  { type: 'ai-title', aiTitle: 'Job list misses cases' }
].map(entry => (entry.message && entry.message.id === 'side' ? { ...entry, isSidechain: true } : entry));

test('a transcript reads as prompts and answers, without tools, reminders and subagents', async t => {
  const projectsDir = createTempDir(t, 'session-text-');
  const filePath = writeTranscript(projectsDir, CONVERSATION);
  const transcript = await readTranscriptText(filePath);
  assert.equal(transcript.title, 'Job list misses cases');
  assert.deepEqual(transcript.blocks.map(({ who, text }) => [who, text]), [
    ['user', 'Why does the job list miss cases?'],
    ['claude', 'Let me look.'],
    ['claude', 'The filter uses the wrong workspace.\n\nI will fix it.'],
    ['user', '/review PR 5']
  ]);
  const text = formatTranscript(ID, transcript);
  assert.match(text, /^Session 1f3a9c2e-0000-4000-8000-000000000001: Job list misses cases\nRan in: work.Api\./);
  assert.match(text, /\] You:\nWhy does the job list miss cases\?\n\n\[.*\] Claude:\nLet me look\./);
  assert.doesNotMatch(text, /TOOL OUTPUT|secret-tool|system-reminder|subagent|Meta line/);

  const found = formatTranscript(ID, transcript, { find: 'WORKSPACE' });
  assert.match(found, /1 message contains "WORKSPACE"\./);
  assert.doesNotMatch(found, /Let me look/);
});

test('without --all only the newest 40 000 characters are printed', async t => {
  const projectsDir = createTempDir(t, 'session-text-long-');
  const long = Array.from({ length: 30 }, (value, index) => answer(`m${index}`, index, [{ type: 'text', text: `${index} ${'x'.repeat(2000)}` }]));
  const transcript = await readTranscriptText(writeTranscript(projectsDir, [prompt(0, 'Start'), ...long]));
  const text = formatTranscript(ID, transcript);
  assert.ok(text.length < 41000);
  assert.match(text, /12 older messages are left out\. --all shows everything\./);
  assert.match(text, /29 x{10}/);
  assert.doesNotMatch(text, /Claude:\n0 x/);
  assert.match(formatTranscript(ID, transcript, { all: true }), /Claude:\n0 x/);
  const single = formatTranscript(ID, { ...transcript, blocks: [{ at: at(0), who: 'claude', text: `start ${'y'.repeat(50000)} end` }] });
  assert.match(single, /…y+ end\n$/);
});

test('a session is found in any project folder, also by a unique beginning of its id', async t => {
  const projectsDir = createTempDir(t, 'session-find-');
  writeTranscript(projectsDir, CONVERSATION, ID, 'H--wt-other');
  writeTranscript(projectsDir, CONVERSATION, '1f3a9c2e-0000-4000-8000-000000000002', 'C--work-Api');
  assert.match((await findTranscript(ID, projectsDir)).filePath, /H--wt-other/);
  assert.match((await findTranscript('1f3a9c2e', projectsDir)).problem, /More than one session/);
  assert.match((await findTranscript('../../etc', projectsDir)).problem, /not the id/);
  assert.match((await findTranscript('abcdef', projectsDir)).problem, /No transcript/);
});

test('the library prints its folders with descriptions, references and sessions', () => {
  const library = emptyLibrary();
  const project = createFolder(library, { name: 'IdentLock', description: 'The product' });
  const area = createFolder(library, { parentId: project.id, name: 'RestApi' });
  area.references.push({ id: 'r1', kind: 'task', value: '4351', repo: null });
  moveSessions(library, ['a'], area.id);
  library.sessions.a.about = 'Fixes the jobs';
  area.doneAt = '2026-12-20T09:00:00.000Z';
  const text = formatLibrary(library, [fakeSession('a', { title: 'Jobs', day: 2 }), fakeSession('b', { title: 'Loose', day: 1 })]);
  assert.match(text, /IdentLock — The product\n {2}RestApi \(done 2026-12-20\)\n {4}References: task 4351\n {4}- 2026-12-02 "Jobs": Fixes the jobs \(id a\)/);
  assert.match(text, /Not sorted yet \(1\):\n {2}- 2026-12-01 "Loose" \(id b\)/);
});

test('the command line reads its arguments and runs on this system', async t => {
  assert.deepEqual(readArguments([ID, '--find', 'x', '--all']), { sessionId: ID, all: true, find: 'x', library: false });
  assert.throws(() => readArguments([]), /session id or --library/);
  assert.throws(() => readArguments(['--find']), /needs a text/);
  assert.throws(() => readArguments(['--nope']), /not known/);

  const configDir = createTempDir(t, 'session-cli-');
  const cockpitDir = path.join(configDir, 'cockpit');
  writeTranscript(path.join(configDir, 'projects'), CONVERSATION);
  changeLibrary(cockpitDir, library => moveSessions(library, [ID], createFolder(library, { name: 'Jobs' }).id));
  const run = args => new Promise(resolve => {
    execFile(process.execPath, [path.join(__dirname, 'sessionText.js'), ...args], {
      env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, TASK_STATUS_FOLDER: cockpitDir }
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
  const session = await run([ID]);
  assert.equal(session.code, 0, session.stderr);
  assert.match(session.stdout, /The filter uses the wrong workspace/);
  const library = await run(['--library']);
  assert.match(library.stdout, /Jobs\n {2}- 2026-12-22 "Job list misses cases" \(id 1f3a9c2e/);
  const wrong = await run(['missing-id']);
  assert.deepEqual([wrong.code, /No transcript of the session missing-id/.test(wrong.stderr)], [1, true]);
});
