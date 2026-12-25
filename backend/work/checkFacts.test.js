// Run: node --test backend/work/checkFacts.test.js
// The facts for the check of all active tasks, with a fake DevOps, a fake git and fake transcripts. All data is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gatherCheckFacts, readFileTail } = require('./checkFacts');
const { ME, config, pullRequest, sources } = require('./testWorkspace');

const NOW = Date.parse('2026-01-20T12:00:00Z');
const at = (day, time = '10:00') => `2026-01-${String(day).padStart(2, '0')}T${time}:00Z`;
const ANNA = { id: 'anna-id', displayName: 'Anna Example' };
const BEN = { id: 'ben-id', displayName: 'Ben Sample' };
const YOU = { id: ME, displayName: 'Pat Owner' };
const API_URL = 'https://host/_git/api-repo';

const workItem = (id, fields = {}, relations = []) => ({
  id,
  rev: 1,
  fields: {
    'System.Title': `Lamp ${id}`, 'System.State': 'Active', 'System.WorkItemType': 'Bug', 'System.TeamProject': 'P', 'System.Reason': 'Approved',
    'System.ChangedDate': at(16), 'Microsoft.VSTS.Common.StateChangeDate': at(15), 'System.CommentCount': 0, ...fields
  },
  relations
});
const linkTo = (rel, id, name) => ({ rel, url: `https://host/wit/workItems/${id}`, attributes: { name } });
const linkToPullRequest = id => ({ rel: 'ArtifactLink', url: `vstfs:///Git/PullRequestId/P%2Faaaa%2F${id}`, attributes: { name: 'Pull Request' } });
const comment = (id, author, content, day, more = {}) => ({ id, author, content, publishedDate: at(day), commentType: 'text', ...more });
const thread = (id, status, comments, more = {}) => ({ id, status, comments, isDeleted: false, ...more });
const task = (id, more = {}) => ({ key: String(id), title: `Lamp ${id}`, itemIds: [id], copies: [], sessions: [], ...more });

// Each DevOps read answers with its value, or with what its function returns or throws
function createDevops(answers = {}) {
  const calls = [];
  const read = (name, fallback) => async (...args) => {
    calls.push({ name, args });
    const answer = answers[name];
    if (answer === undefined) return fallback;
    return typeof answer === 'function' ? answer(...args) : answer;
  };
  return {
    calls,
    getWorkItemsWithRelations: read('getWorkItemsWithRelations', []),
    getWorkItemFields: read('getWorkItemFields', []),
    getWorkItemComments: read('getWorkItemComments', { totalCount: 0, comments: [] }),
    getPullRequest: read('getPullRequest', null),
    getThreads: read('getThreads', []),
    getPolicyEvaluations: read('getPolicyEvaluations', []),
    getBuildTimeline: read('getBuildTimeline', [])
  };
}

// Answers by git command. "ahead-behind" is the for-each-ref that compares branches with a target branch.
function createGit(answers = {}) {
  const calls = [];
  const git = async (folder, args, options = {}) => {
    const command = args.includes('fetch') ? 'fetch'
      : args[0] === 'for-each-ref' && args.some(arg => arg.includes('ahead-behind')) ? 'ahead-behind' : args[0];
    calls.push({ folder, command, args, options });
    const answer = answers[command];
    if (answer === undefined) throw new Error(`Command failed: git ${args.join(' ')}\nfatal: not expected by the test`);
    return typeof answer === 'function' ? answer(folder, args, options) : answer;
  };
  return { git, calls, foldersOf: command => calls.filter(call => call.command === command).map(call => call.folder) };
}

const worktreeList = (...worktrees) => worktrees.map(([folder, head, branch]) => (
  `worktree ${folder}\nHEAD ${head}\n${branch ? `branch refs/heads/${branch}` : 'detached'}\n`)).join('\n');
const refList = refs => Object.entries(refs).map(([name, sha]) => `${name}\t${sha}\n`).join('');
const commitLog = (...commits) => commits.map(([sha, parents, day, subject]) => `${sha}\x1f${parents}\x1f${at(day)}\x1f${subject}\x1e\n`).join('');
const cleanStatus = branch => ['# branch.oid abc', `# branch.head ${branch}`, ''].join('\0');
const diskCopy = (folder, branch, mainClonePath) => ({ name: path.basename(folder), isRepoCopy: true, path: folder, branch, remoteUrl: API_URL, mainClonePath, submodules: [] });

const noTranscripts = async () => { throw new Error('No transcript expected'); };

function gather({ tasks, sourceValues, devops = createDevops(), git = createGit().git, readTail = noTranscripts }) {
  return gatherCheckFacts({ tasks, sources: sourceValues, devops, git, readFileTail: readTail, timeZone: 'UTC', now: () => NOW });
}

test('a work item has its state, texts, newest comments and related items from one batched read', async () => {
  const item = workItem(1001, {
    'System.Description': '<div>The lamp <b>stays</b> on.</div><div>Steps:&nbsp;<br>1. Switch it off</div>',
    'System.CommentCount': 5
  }, [
    linkTo('System.LinkTypes.Hierarchy-Reverse', 1000, 'Parent'), linkTo('System.LinkTypes.Related', 1002, 'Related'),
    { rel: 'Hyperlink', url: 'https://host/wiki/workItems/7' }, linkToPullRequest(6)
  ]);
  const devops = createDevops({
    getWorkItemComments: {
      totalCount: 5,
      comments: [
        { createdBy: ANNA, createdDate: at(17), text: '<p>Still on.</p>' },
        { createdBy: YOU, createdDate: at(16), text: 'Looking' },
        { createdBy: BEN, createdDate: at(15), text: 'Seen &amp; confirmed' }
      ]
    },
    getWorkItemFields: [
      { id: 1000, fields: { 'System.Title': 'Lighting', 'System.State': 'Active', 'System.WorkItemType': 'Feature', 'System.AssignedTo': YOU } },
      { id: 1002, fields: { 'System.Title': 'Logout in the API', 'System.State': 'Closed', 'System.WorkItemType': 'Bug', 'System.AssignedTo': BEN } }
    ],
    getPullRequest: () => pullRequest(6, 'fix/1001-old', { status: 'completed', closedDate: at(10, '11:29'), targetRefName: 'refs/heads/dev' })
  });
  const { linesByTask } = await gather({ tasks: [task(1001)], sourceValues: sources([item]), devops });

  assert.deepEqual(linesByTask.get('1001').slice(0, 7), [
    'Work item #1001 Bug "Lamp 1001": Active since 15 Jan (reason "Approved"), last changed 16 Jan, 5 comments',
    '  Description: "The lamp stays on. / Steps: / 1. Switch it off"',
    '  Comment by Ben, 15 Jan 10:00: "Seen & confirmed"',
    '  Comment by you, 16 Jan 10:00: "Looking"',
    '  Comment by Anna, 17 Jan 10:00: "Still on."',
    '  Parent: #1000 Feature, Active, assigned to you: "Lighting"',
    '  Related: #1002 Bug, Closed, assigned to Ben: "Logout in the API"'
  ]);
  const fieldReads = devops.calls.filter(({ name }) => name === 'getWorkItemFields');
  assert.deepEqual(fieldReads.map(({ args }) => args[0]), [[1000, 1002]]);
  assert.deepEqual(devops.calls.find(({ name }) => name === 'getWorkItemComments').args, ['P', 1001, 3]);
});

test('PR lines: votes in words, a thread that waits for the answer, and the errors of a failed build', async () => {
  const open = pullRequest(7, 'fix/1001-x', {
    status: 'active', targetRefName: 'refs/heads/dev', mergeStatus: 'conflicts', description: 'Fixes the lamp.\n\nSecond line.',
    repository: { id: 'aaaa', name: 'api-repo', project: { name: 'P', id: 'project-id' } },
    reviewers: [
      { ...ANNA, vote: 10, isRequired: true },
      { ...BEN, vote: -5 },
      { id: 'team-id', displayName: '[P]\\Api Team', isContainer: true, vote: 0 },
      { ...YOU, vote: 0 }
    ],
    threads: [
      thread(56, 'fixed', [comment(4, BEN, 'Typo', 13), comment(5, YOU, 'Fixed', 14)]),
      thread(55, 'active', [comment(1, ANNA, 'Why **here**?', 14), comment(2, YOU, 'Because of the cache.', 15), comment(3, ANNA, 'Please move it.', 16)],
        { threadContext: { filePath: '/src/Foo.cs', rightFileStart: { line: 42 } } }),
      thread(57, 'active', [comment(6, BEN, 'Ben voted', 13, { commentType: 'system' })], { properties: { CodeReviewThreadType: { $value: 'VoteUpdate' } } })
    ]
  });
  const devops = createDevops({
    getPullRequest: id => {
      assert.equal(id, 6);
      return pullRequest(6, 'fix/1001-old', {
        status: 'completed', closedDate: at(10, '11:29'), targetRefName: 'refs/heads/dev', reviewers: [{ ...ANNA, vote: 5, isRequired: true }]
      });
    },
    getThreads: (repoId, id) => (id === 6 ? [thread(40, 'fixed', [comment(9, ANNA, 'Nit', 9)])] : []),
    getPolicyEvaluations: [
      { status: 'rejected', configuration: { isBlocking: true, type: { displayName: 'Build' }, settings: { buildDefinitionId: 12 } }, context: { buildId: 81, isExpired: true } },
      { status: 'approved', configuration: { isBlocking: true, type: { displayName: 'Minimum number of reviewers' }, settings: {} }, context: {} },
      { status: 'notApplicable', configuration: { isBlocking: false, type: { displayName: 'Status' } }, context: {} }
    ],
    getBuildTimeline: [
      { type: 'Job', name: 'Job', order: 1, issues: [{ type: 'error', message: 'Process exited with code 1.' }] },
      { type: 'Task', name: 'Build solution', order: 3, issues: [{ type: 'warning', message: 'Old SDK' }, { type: 'error', message: 'There is not enough space on the disk.' }] }
    ]
  });
  const sourceValues = sources([workItem(1001, {}, [linkToPullRequest(6)])], { pullRequests: [open], builds: [{ definition: { id: 12, name: 'Api PR build' } }] });
  const { linesByTask, problems } = await gather({ tasks: [task(1001)], sourceValues, devops });

  assert.deepEqual(linesByTask.get('1001').slice(1), [
    'PR 7 in Api "PR 7": open, merge conflicts, auto-complete off, fix/1001-x → dev, created 1 Jan',
    '  Reviewers: Anna approved (required), Ben waiting for author, you no vote',
    '  Description: "Fixes the lamp. / Second line."',
    '  Thread 55, active, src/Foo.cs:42, waits for your answer: Anna 14 Jan: "Why **here**?" / You 15 Jan: "Because of the cache." / Anna 16 Jan: "Please move it."',
    '  Thread 56, fixed: Ben 13 Jan: "Typo" / You 14 Jan: "Fixed"',
    '  Build "Api PR build" (blocking): rejected, build 81, result out of date, it must run again; errors: "Build solution: There is not enough space on the disk." / "Job: Process exited with code 1."',
    '  Policy "Minimum number of reviewers" (blocking): approved',
    'PR 6 in Api "PR 6": merged on 10 Jan 11:29, fix/1001-old → dev, created 1 Jan',
    '  Reviewers: Anna approved with suggestions (required)',
    '  1 resolved thread: 1 fixed',
    'No copy or local branch of this task on this PC',
    'No Claude session of this task was found'
  ]);
  assert.deepEqual(problems, []);
  // Builds and policies are read only for the open PR
  assert.deepEqual(devops.calls.filter(({ name }) => name === 'getPolicyEvaluations').map(({ args }) => args), [['P', 'project-id', 7]]);
  assert.deepEqual(devops.calls.filter(({ name }) => name === 'getBuildTimeline').map(({ args }) => args), [['P', 81]]);
});

// One repository: the main copy on dev and a worktree of task 1001 with 2 commits that are on no server branch
function oneRepository({ fetch = '', cherry } = {}) {
  return createGit({
    worktree: worktreeList(['C:/work/Main/Api', 'd9d9', 'dev'], ['C:/work/1001-api', 'c3c3', 'fix/1001-x']),
    status: ['# branch.oid c3c3', '# branch.head fix/1001-x', '# branch.upstream origin/fix/1001-x', '# branch.ab +2 -0',
      '1 .M N... 100644 100644 100644 h1 h2 src/Foo.cs', '? notes.txt', ''].join('\0'),
    fetch,
    'for-each-ref': refList({
      'refs/heads/dev': 'd9d9', 'refs/heads/fix/1001-x': 'c3c3', 'refs/heads/fix/1001-y': 'e5e5',
      'refs/remotes/origin/dev': 'd9d9', 'refs/remotes/origin/fix/1001-x': 'c1c1'
    }),
    log: commitLog(['c3c3', 'c2c2', 12, 'Second fix'], ['c2c2', 'c1c1', 11, 'First fix'], ['e5e5', 'd9d9', 13, 'Try it']),
    'rev-list': (folder, args) => (args.includes('origin/fix/1001-x...HEAD') ? '0\t2\n' : assert.fail(args.join(' '))),
    'ahead-behind': (folder, args) => {
      assert.ok(args.includes('--format=%(refname)%09%(ahead-behind:origin/dev)'));
      return 'refs/remotes/origin/fix/1001-x\t5 3\nrefs/heads/fix/1001-x\t7 3\n';
    },
    cherry: cherry || ((folder, args) => (args[2] === 'HEAD' ? '- c2c2\n+ c3c3\n' : '+ e5e5\n'))
  });
}

const oneRepositorySources = (more = {}) => sources([workItem(1001)], {
  pullRequests: [pullRequest(7, 'fix/1001-x', { status: 'active', targetRefName: 'refs/heads/dev' })],
  disk: { entries: [], unreadableFolders: [], copies: [diskCopy('C:/work/Main/Api', 'dev', 'C:/work/Main/Api'), diskCopy('C:/work/1001-api', 'fix/1001-x', 'C:/work/Main/Api')] },
  ...more
});
const taskWithCopy = () => task(1001, { copies: [{ repo: 'Api', path: 'C:/work/1001-api', branch: 'fix/1001-x' }] });

test('a copy with commits on no server branch says which of them are already in the PR branch, and so does a local branch', async () => {
  const { git, foldersOf } = oneRepository();
  const { linesByTask, otherLines, problems } = await gather({ tasks: [taskWithCopy()], sourceValues: oneRepositorySources(), git });

  const gitLines = linesByTask.get('1001').filter(line => /^(Copy|Local branch|  \d)/.test(line));
  assert.deepEqual(gitLines, [
    'Copy C:/work/1001-api (Api, branch fix/1001-x): 1 changed file and 1 file not in git (src/Foo.cs, notes.txt); '
      + '2 commits not pushed to origin/fix/1001-x; origin/fix/1001-x has 5 commits not in origin/dev (origin/dev has 3 newer commits)',
    '  2 commits on no server branch: "Second fix" (12 Jan), "First fix" (11 Jan); 1 already in origin/fix/1001-x under another id, 1 not in it',
    'Local branch fix/1001-y in Api (C:/work/Main/Api), not checked out: origin/fix/1001-y does not exist; '
      + '1 commit on no server branch: "Try it" (13 Jan); it is not in origin/fix/1001-x'
  ]);
  assert.deepEqual([otherLines, problems], [[], []]);
  // The repository was found once, fetched once, and its commits were listed once for all copies and branches
  assert.deepEqual([foldersOf('worktree').length, foldersOf('fetch').length, foldersOf('log').length], [1, 1, 1]);
});

test('worktrees of one repository are fetched once, even when nothing groups them beforehand', async () => {
  const apiWorktrees = worktreeList(['C:/work/Main/Api', 'd9d9', 'dev'], ['C:/work/1001-a', 'a1a1', 'fix/1001-a'],
    ['C:/work/1001-b', 'b1b1', 'fix/1001-b'], ['C:/work/1002-a', 'a2a2', 'fix/1002-a']);
  const { git, foldersOf } = createGit({
    worktree: folder => (folder.startsWith('C:/work/Db') ? worktreeList(['C:/work/Db', 'f0f0', 'fix/1002-db']) : apiWorktrees),
    status: folder => cleanStatus(folder.endsWith('Db') ? 'fix/1002-db' : `fix/${folder.split('/').pop()}`),
    fetch: '',
    'for-each-ref': folder => (folder.startsWith('C:/work/Db')
      ? refList({ 'refs/heads/fix/1002-db': 'f0f0', 'refs/remotes/origin/fix/1002-db': 'f0f0', 'refs/remotes/origin/main': 'f0f0' })
      : refList({
        'refs/heads/fix/1001-a': 'a1a1', 'refs/heads/fix/1001-b': 'b1b1', 'refs/heads/fix/1002-a': 'a2a2', 'refs/remotes/origin/dev': 'd9d9',
        'refs/remotes/origin/fix/1001-a': 'a1a1', 'refs/remotes/origin/fix/1001-b': 'b1b1', 'refs/remotes/origin/fix/1002-a': 'a2a2'
      })),
    log: '',
    'ahead-behind': (folder, args) => args.slice(2).map(name => `${name}\t1 0\n`).join('')
  });
  const tasks = [
    task(1001, { copies: ['C:/work/1001-a', 'C:/work/1001-b'].map(folder => ({ repo: 'Api', path: folder, branch: `fix/${path.basename(folder)}` })) }),
    task(1002, { copies: [{ repo: 'Api', path: 'C:/work/1002-a', branch: 'fix/1002-a' }, { repo: 'Api', path: 'C:/work/Db', branch: 'fix/1002-db' }] })
  ];
  const { linesByTask } = await gather({ tasks, sourceValues: sources([workItem(1001), workItem(1002)]), git });

  assert.deepEqual(foldersOf('fetch').map(folder => (folder.startsWith('C:/work/Db') ? 'Db' : 'Api')).sort(), ['Api', 'Db']);
  assert.equal(foldersOf('status').length, 4);
  assert.deepEqual(linesByTask.get('1001').filter(line => line.startsWith('Copy')), [
    'Copy C:/work/1001-a (Api, branch fix/1001-a): nothing uncommitted; same as origin/fix/1001-a; origin/fix/1001-a has 1 commit not in origin/dev',
    'Copy C:/work/1001-b (Api, branch fix/1001-b): nothing uncommitted; same as origin/fix/1001-b; origin/fix/1001-b has 1 commit not in origin/dev'
  ]);
});

test('the end of a transcript gives the last prompts and answer, without tool results, wrappers and the cut first line', async () => {
  const user = (content, time, more = {}) => ({ type: 'user', isSidechain: false, message: { role: 'user', content }, timestamp: `2026-01-17T${time}:00.000Z`, ...more });
  const claude = (id, content, time, stop = 'end_turn') => ({
    type: 'assistant', isSidechain: false, message: { id, role: 'assistant', model: 'some-model', content, stop_reason: stop }, timestamp: `2026-01-17T${time}:00.000Z`
  });
  const newest = [
    JSON.stringify(user('Cut prompt', '20:00')),
    JSON.stringify(user('First prompt', '20:10')),
    JSON.stringify(claude('m1', [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }], '20:11', 'tool_use')),
    JSON.stringify(user([{ type: 'tool_result', tool_use_id: 't1', content: 'Tool output that is no prompt' }], '20:12')),
    JSON.stringify(user('<command-name>/clear</command-name>', '20:20')),
    JSON.stringify(user('<local-command-stdout>done</local-command-stdout>', '20:21')),
    JSON.stringify(user('Second prompt\nwith two lines', '21:30')),
    JSON.stringify(user('Third prompt', '21:35')),
    JSON.stringify(user('Kept for Claude only', '21:36', { isMeta: true })),
    JSON.stringify(claude('m2', [{ type: 'text', text: 'Done with the fix.' }], '21:40', null)),
    JSON.stringify(claude('m2', [{ type: 'text', text: 'Shall I push it?' }], '21:41')),
    '{"type":"assistant","mess'
  ].join('\n');
  const older = [
    JSON.stringify({ ...user('Pick one', '10:00'), timestamp: '2026-01-16T10:00:00.000Z' }),
    JSON.stringify({ ...claude('m3', [{ type: 'tool_use', id: 't2', name: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?' }] } }], '10:01', 'tool_use'), timestamp: '2026-01-16T10:01:00.000Z' })
  ].join('\n');
  const tails = { 'C:/t/new.jsonl': { text: newest.slice(10), isWholeFile: false }, 'C:/t/old.jsonl': { text: older, isWholeFile: true } };
  const asked = [];
  const readTail = async (filePath, maxBytes) => {
    asked.push([filePath, maxBytes]);
    if (!tails[filePath]) throw new Error(`ENOENT: no such file or directory, open '${filePath}'`);
    return tails[filePath];
  };
  const sessions = [
    { id: '2abc-test', title: 'Older', filePath: 'C:/t/old.jsonl', lastActivityAt: '2026-01-16T10:01:00.000Z' },
    { id: '3def-test', title: 'Gone', filePath: 'C:/t/gone.jsonl', lastActivityAt: '2026-01-15T10:00:00.000Z' },
    { id: '1fba-test', title: 'Fix 1001', filePath: 'C:/t/new.jsonl', lastActivityAt: '2026-01-17T21:41:00.000Z' },
    { id: '4ghi-test', title: 'Too old', filePath: 'C:/t/older.jsonl', lastActivityAt: '2026-01-14T10:00:00.000Z' }
  ];
  const { linesByTask, problems } = await gather({ tasks: [task(1001, { sessions })], sourceValues: sources([workItem(1001)]), readTail });

  assert.deepEqual(linesByTask.get('1001').slice(-8), [
    'Session "Fix 1001", id 1fba-test, last active 17 Jan 21:41',
    '  You 17 Jan 21:30: "Second prompt / with two lines"',
    '  You 17 Jan 21:35: "Third prompt"',
    '  Claude 17 Jan 21:41: "Done with the fix. / Shall I push it?" (ends with a question to you)',
    'Session "Older", id 2abc-test, last active 16 Jan 10:01',
    '  You 16 Jan 10:00: "Pick one"',
    '  Waits for your answer to its question: "Which colour?"',
    'Session "Gone", id 3def-test: its transcript cannot be read: ENOENT: no such file or directory, open \'C:/t/gone.jsonl\''
  ]);
  assert.deepEqual(problems, ['Session "Gone", id 3def-test: its transcript cannot be read: ENOENT: no such file or directory, open \'C:/t/gone.jsonl\'']);
  // Only the 3 newest sessions are read. A whole file needs no second, longer read.
  assert.deepEqual([...new Set(asked.map(([filePath]) => filePath))].sort(), ['C:/t/gone.jsonl', 'C:/t/new.jsonl', 'C:/t/old.jsonl']);
});

test('the default reader gives the end of a file and says whether it starts at the beginning', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'check-facts-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const filePath = path.join(folder, 'one.jsonl');
  fs.writeFileSync(filePath, 'aaaa\nbbbb\ncccc\n');
  assert.deepEqual(await readFileTail(filePath, 7), { text: 'b\ncccc\n', isWholeFile: false });
  assert.deepEqual(await readFileTail(filePath, 100), { text: 'aaaa\nbbbb\ncccc\n', isWholeFile: true });
});

test('a failure becomes a line and a problem, and the other facts are still there', async () => {
  const { git } = oneRepository({
    fetch: async () => { throw new Error("Command failed: git fetch -q origin\nfatal: unable to access 'https://host/': Could not resolve host: host"); }
  });
  const devops = createDevops({ getPullRequest: async () => { throw new Error('DevOps did not answer in time.'); } });
  const sourceValues = oneRepositorySources({ openItems: [workItem(1001, {}, [linkToPullRequest(6)])] });
  const { linesByTask, problems } = await gather({ tasks: [taskWithCopy()], sourceValues, devops, git });

  const lines = linesByTask.get('1001');
  const fetchLine = "git fetch in C:/work/1001-api failed: unable to access 'https://host/': Could not resolve host: host. What git says about the server below may be old.";
  assert.ok(lines.includes('PR 6: DevOps did not answer in time'));
  assert.ok(lines.includes(fetchLine));
  assert.ok(lines.some(line => line.startsWith('PR 7 in Api')));
  assert.ok(lines.some(line => line.startsWith('Copy C:/work/1001-api (Api, branch fix/1001-x): 1 changed file')));
  assert.deepEqual(problems.sort(), ['PR 6: DevOps did not answer in time', fetchLine].sort());
});

test('a fetch tries the DevOps token first, sent only to the DevOps address, and else the usual way', async t => {
  process.env[config.devops.tokenEnvironmentVariable] = 'made-up-token';
  t.after(() => delete process.env[config.devops.tokenEnvironmentVariable]);
  const { git, calls } = oneRepository({
    fetch: async (folder, args, options) => {
      if (options.env) throw new Error('Command failed: git fetch\nfatal: Authentication failed');
      return '';
    }
  });
  const { linesByTask, problems } = await gather({ tasks: [taskWithCopy()], sourceValues: oneRepositorySources(), git });

  const fetches = calls.filter(({ command }) => command === 'fetch');
  assert.equal(fetches.length, 2);
  const { env } = fetches[0].options;
  assert.deepEqual([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_KEY_0, env.GIT_CONFIG_VALUE_0, env.GIT_CONFIG_KEY_1],
    ['2', `credential.${config.devops.url}.helper`, '', `http.${config.devops.url}.extraHeader`]);
  assert.equal(env.GIT_CONFIG_VALUE_1, `Authorization: Basic ${Buffer.from(':made-up-token').toString('base64')}`);
  assert.equal(fetches[1].options.env, undefined);
  // The token is never on a command line
  assert.ok(calls.every(({ args }) => !args.join(' ').includes('made-up-token') && !args.join(' ').includes(Buffer.from(':made-up-token').toString('base64'))));
  assert.ok(!linesByTask.get('1001').some(line => line.startsWith('git fetch')));
  assert.deepEqual(problems, []);
});

test('copies whose branch names no open task and that have commits on no server branch are listed apart', async () => {
  const { git, foldersOf } = createGit({
    worktree: worktreeList(['C:/work/Main/Api', 'd9d9', 'dev'], ['C:/work/old-fix', 'f2f2', 'fix/900-old-thing'],
      ['C:/work/trial', 'm1m1', null], ['C:/work/1001-other', 'g1g1', 'fix/1001-z']),
    'for-each-ref': refList({ 'refs/heads/dev': 'd9d9', 'refs/remotes/origin/dev': 'd9d9' }),
    log: commitLog(['f2f2', 'f1f1', 12, 'Second try'], ['f1f1', 'd9d9', 11, 'First try'], ['m1m1', 'd9d9 x1x1', 13, 'Merge trial'], ['g1g1', 'd9d9', 14, 'Open task work'])
  });
  const finished = { id: 900, fields: { 'System.State': 'Resolved', 'System.AssignedTo': YOU, 'System.Title': 'Old thing' } };
  const sourceValues = sources([workItem(1001), workItem(1002)], {
    otherItems: [finished],
    disk: { entries: [], unreadableFolders: [], copies: ['C:/work/Main/Api', 'C:/work/old-fix', 'C:/work/trial', 'C:/work/1001-other'].map(folder => diskCopy(folder, null, 'C:/work/Main/Api')) }
  });
  const { otherLines, linesByTask } = await gather({ tasks: [task(1002)], sourceValues, git });

  assert.deepEqual(otherLines, [
    'Copy C:/work/old-fix (Api, branch fix/900-old-thing): 2 commits on no server branch, the newest "Second try" (12 Jan); its branch names your task #900 (Resolved)',
    'Copies whose only commits on no server branch are merge commits (trial merges): C:/work/trial'
  ]);
  assert.deepEqual(linesByTask.get('1002').filter(line => line.startsWith('No copy')), ['No copy or local branch of this task on this PC']);
  // No task needs this repository's newest state from the server
  assert.equal(foldersOf('fetch').length, 0);
});
