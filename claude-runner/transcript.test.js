// Run: node --test "claude-runner/*.test.js"
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { transcriptPath, readTranscriptPage, readNewestPage } = require('./transcript');
const { mergeLiveMessages } = require('./pageMessages');

const at = second => new Date(Date.UTC(2026, 0, 1, 10, 0, second)).toISOString();
let lastUuid = 0;
const line = (type, second, values) => ({ parentUuid: null, isSidechain: false, type, uuid: `u${lastUuid += 1}`, timestamp: at(second), ...values });

const prompt = (text, second, extra = {}) => line('user', second, { message: { role: 'user', content: text }, ...extra });
const answer = (id, second, content, extra = {}) => line('assistant', second, {
  message: {
    id, model: 'some-model', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    usage: { input_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 3, cache_creation: { ephemeral_1h_input_tokens: 20 } }
  },
  ...extra
});
const bash = (id, command, input = {}) => ({ type: 'tool_use', id, name: 'Bash', input: { command, ...input } });
const result = (toolUseId, content, second, extra = {}) => prompt([{ type: 'tool_result', tool_use_id: toolUseId, content, ...extra }], second);
const compaction = second => line('system', second, { subtype: 'compact_boundary', compactMetadata: { postTokens: 5000 } });

function writeFile(t, entries) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const filePath = path.join(folder, 'session.jsonl');
  fs.writeFileSync(filePath, entries.map(entry => `${JSON.stringify(entry)}\n`).join(''));
  return filePath;
}

const textsOf = messages => messages.map(message => `${message.role}: ${message.parts.map(part => part.text || `[${part.title}]`).join(' | ')}`);

test('one answer that is written as several lines is one message with the results of its tools', async t => {
  const filePath = writeFile(t, [
    prompt('Run the tests', 1),
    answer('m1', 2, [{ type: 'thinking', thinking: 'secret' }]),
    answer('m1', 3, 'I run them.'),
    answer('m1', 4, [bash('t1', 'npm test', { description: 'Run the unit tests' })]),
    result('t1', '\u001b[32mok\u001b[0m <system-reminder>hidden</system-reminder>', 5),
    answer('m1', 6, [bash('t2', 'npm run lint')]),
    result('t2', [{ type: 'text', text: 'bad' }], 7, { is_error: true })
  ]);
  const { messages, hasOlder } = await readTranscriptPage(filePath, { limit: 50 });
  assert.equal(hasOlder, false);
  assert.deepEqual(messages[1], {
    id: 'm1', role: 'claude', at: at(3), parts: [
      { type: 'text', text: 'I run them.' },
      { type: 'tool', toolUseId: 't1', name: 'Bash', title: 'Run the unit tests', input: 'npm test', result: 'ok', isShortened: false, isError: false, isRunning: false },
      { type: 'tool', toolUseId: 't2', name: 'Bash', title: 'npm run lint', input: 'npm run lint', result: 'bad', isShortened: false, isError: true, isRunning: false }
    ]
  });
});

test('shows only what the user and Claude wrote, and important events as notices', async t => {
  const queued = { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, source_uuid: 'client-1', prompt: [{ type: 'text', text: 'While you work' }] };
  const filePath = writeFile(t, [
    { type: 'mode', mode: 'normal' },
    prompt('Hello <system-reminder>hidden</system-reminder>', 1),
    prompt('Reminder', 2, { isMeta: true }),
    prompt('Of a subagent', 2, { isSidechain: true }),
    prompt('<task-notification>done</task-notification>', 2),
    prompt('<command-name>/compact</command-name><command-args></command-args>', 3),
    line('system', 3, { subtype: 'stop_hook_summary', content: 'hook' }),
    compaction(4),
    prompt('Summary', 4, { isCompactSummary: true }),
    answer('old', 1, 'Written again by the compaction'),
    line('attachment', 5, { attachment: queued }),
    line('attachment', 5, { attachment: { ...queued, commandMode: 'task-notification' } }),
    line('system', 5, { subtype: 'local_command', content: '<local-command-stdout>Total cost: 1</local-command-stdout>' }),
    line('system', 5, { subtype: 'local_command', content: '<command-name>/usage</command-name>' }),
    answer('e1', 6, 'API Error', { isApiErrorMessage: true }),
    answer('e2', 6, [{ type: 'text', text: 'No response requested.' }], { message: { id: 'e2', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } }),
    prompt([{ type: 'text', text: 'Look' }, { type: 'image', source: {} }], 7),
    prompt([{ type: 'text', text: '[Request interrupted by user for tool use]' }], 8)
  ]);
  const { messages } = await readTranscriptPage(filePath, { limit: 50 });
  assert.deepEqual(textsOf(messages), [
    'user: Hello',
    'user: /compact',
    'notice: The conversation was shortened to a summary here. Claude no longer sees the older messages word for word.',
    'user: While you work',
    'notice: Total cost: 1',
    'notice: API Error',
    'user: Look | [Image]',
    'notice: You stopped Claude here.'
  ]);
  assert.equal(messages[3].id, 'client-1');
});

test('long tool texts are shortened', async t => {
  const filePath = writeFile(t, [answer('m1', 1, [bash('t1', 'x'.repeat(5000))]), result('t1', 'y'.repeat(5000), 2), answer('m2', 3, [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'a.js', old_string: 'one\ntwo', replace_all: true } }])]);
  const { messages } = await readTranscriptPage(filePath, { limit: 50 });
  const [part] = messages[0].parts;
  assert.deepEqual([part.input.length, part.result.length, part.title.length, part.isShortened], [4000, 4000, 120, true]);
  assert.equal(messages[1].parts[0].input, 'file_path: a.js\nold_string:\none\ntwo\nreplace_all: true');
});

test('older pages follow each other without gaps and repetitions', async t => {
  const entries = Array.from({ length: 25 }, (_, index) => [
    prompt(`Question ${index}`, index * 10),
    answer(`m${index}`, index * 10 + 1, [bash(`t${index}`, 'ls')]),
    result(`t${index}`, `result ${index}`, index * 10 + 2),
    answer(`m${index}`, index * 10 + 3, `Text ${index}`)
  ]).flat();
  const filePath = writeFile(t, entries);
  const all = (await readTranscriptPage(filePath, { limit: 200 })).messages;
  assert.equal(all.length, 50);

  const pages = [];
  let before = null;
  let hasOlder = true;
  while (hasOlder) {
    const page = await readTranscriptPage(filePath, { before, limit: 7 });
    pages.unshift(...page.messages);
    before = page.messages[0].id;
    hasOlder = page.hasOlder;
  }
  assert.deepEqual(pages, all);
  assert.deepEqual((await readTranscriptPage(filePath, { before: 'unknown', limit: 7 })).messages, []);
});

test('the size and the cache follow the rules of the desktop page', async t => {
  const entries = [prompt('Hi', 0), answer('m1', 10, 'One'), prompt('And?', 20), answer('m2', 30, 'Two'), answer('m2', 40, 'Three')];
  const { usage, model } = await readNewestPage(writeFile(t, entries), 50);
  assert.deepEqual(usage, { tokens: 124, cacheWarmUntil: new Date(Date.parse(at(20)) + 60 * 60 * 1000).toISOString() });
  assert.equal(model, 'some-model');

  const compacted = await readNewestPage(writeFile(t, [...entries, compaction(50)]), 50);
  assert.deepEqual(compacted.usage, { tokens: 5121, cacheWarmUntil: null });
  const empty = await readNewestPage(writeFile(t, [prompt('Hi', 0)]), 50);
  assert.deepEqual([empty.usage, empty.model], [null, null]);
});

test('survives damaged lines, an unfinished last line, Windows line ends and very long lines', async t => {
  const filePath = writeFile(t, [prompt('First', 1), answer('m1', 2, [bash('t1', 'cat')]), result('t1', `é${'z'.repeat(3 * 1024 * 1024)}`, 3)]);
  fs.appendFileSync(filePath, `not json\r\n\n${JSON.stringify(prompt('Žluťoučký', 4))}\r\n{"type":"user","mess`);
  const { messages } = await readTranscriptPage(filePath, { limit: 50 });
  assert.deepEqual(textsOf(messages), ['user: First', 'claude: [cat]', 'user: Žluťoučký']);
  assert.ok(messages[1].parts[0].result.startsWith('éz'));
});

test('opens a transcript of 60 MB fast', async t => {
  const filePath = writeFile(t, []);
  const block = [prompt('Question', 1), answer('m', 2, [bash('t', 'ls')]), result('t', 'r'.repeat(100000), 3)].map(entry => JSON.stringify(entry)).join('\n');
  const file = fs.openSync(filePath, 'w');
  for (let index = 0; index < 600; index += 1) fs.writeSync(file, `${block.replaceAll('"id":"m"', `"id":"m${index}"`).replaceAll(/"uuid":"u\d+"/g, () => `"uuid":"x${lastUuid += 1}"`)}\n`);
  fs.closeSync(file);
  assert.ok(fs.statSync(filePath).size > 60 * 1000 * 1000);

  const startedAt = performance.now();
  const { messages, hasOlder } = await readNewestPage(filePath, 50);
  const milliseconds = performance.now() - startedAt;
  assert.deepEqual([messages.length, hasOlder], [50, true]);
  assert.ok(milliseconds < 500, `${milliseconds} ms`);
});

// Windows: <drive>:\wt\my app\ is in "<drive>--wt-my-app"; Linux: /wt/my app/ is in "-wt-my-app"
test('finds the transcript like Claude does', () => {
  const projectsDir = path.join(os.tmpdir(), 'projects');
  const root = path.parse(process.cwd()).root;
  const folderName = process.platform === 'win32' ? `${root[0]}--wt-my-app` : '-wt-my-app';
  assert.equal(transcriptPath(projectsDir, `${path.join(root, 'wt', 'my app')}${path.sep}`, 'id'), path.join(projectsDir, folderName, 'id.jsonl'));
});

test('live messages replace older versions and are added when the transcript does not have them yet', () => {
  const message = (id, second, text) => ({ id, at: at(second), parts: [{ type: 'text', text }] });
  const merged = mergeLiveMessages(
    [message('b', 2, 'Half'), message('c', 3, 'C')],
    [message('a', 1, 'On an older page'), message('b', 2, 'Whole'), message('d', 4, 'New')]
  );
  assert.deepEqual(merged.map(({ id, parts }) => [id, parts[0].text]), [['b', 'Whole'], ['c', 'C'], ['d', 'New']]);
});
