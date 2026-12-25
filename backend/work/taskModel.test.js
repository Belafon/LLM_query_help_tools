// Run: node --test backend/work/taskModel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTaskOverview, idsToLookUp, containsNumber, findTaskNumbers, pullRequestTurn, taskTurn } = require('./taskModel');

const ME = 'me-id';
const API = { name: 'Api', id: 'AAAA-1', project: 'P', repository: 'api-repo', titleMark: 'API' };
const WEB = { name: 'Web', id: 'bbbb-2', project: 'P', repository: 'web-repo', titleMark: 'WEB' };
const LIB = { name: 'Lib', id: 'cccc-3', project: 'P', repository: 'lib-repo', titleMark: null };

const config = {
  devops: { url: 'https://devops.example/Org', finishedStates: ['Closed', 'Done'] },
  stateGroups: { active: ['Active', 'Review'], notStarted: ['New'], waiting: ['Waiting'], parked: ['Postponed'] },
  repos: [API, WEB, LIB]
};

function item(id, { state = 'New', title = `Task ${id}`, parent, children = [], prs = [], assignedTo = ME, relations = [] } = {}) {
  const hierarchy = (direction, otherId) => ({ rel: `System.LinkTypes.Hierarchy-${direction}`, url: `https://devops.example/Org/_apis/wit/workItems/${otherId}` });
  return {
    id,
    fields: { 'System.Title': title, 'System.State': state, 'System.TeamProject': 'My Project', 'System.AssignedTo': { id: assignedTo } },
    relations: [
      ...(parent ? [hierarchy('Reverse', parent)] : []),
      ...children.map(child => hierarchy('Forward', child)),
      ...prs.map(([repo, prId]) => ({ rel: 'ArtifactLink', url: `vstfs:///Git/PullRequestId/project%2F${repo.id}%2f${prId}` })),
      ...relations
    ]
  };
}

const reviewer = (name, vote = 0, isRequired = true, extra = {}) => ({ id: name, displayName: `${name} Surname`, vote, isRequired, ...extra });
const comment = (author, extra = {}) => ({ author: { id: author }, commentType: 'text', ...extra });
const thread = (status, ...comments) => ({ status, comments });

function pr(id, { repo = API, branch = `fix/${id}-x`, ...rest } = {}) {
  return {
    pullRequestId: id, title: `PR ${id}`, sourceRefName: `refs/heads/${branch}`, isDraft: false, mergeStatus: 'succeeded',
    repository: { id: repo.id.toLowerCase(), name: repo.repository, project: { name: 'My Project' } },
    reviewers: [], threads: [], ...rest
  };
}

function build(input) {
  return buildTaskOverview({
    config, userId: ME, openItems: [], otherItems: [], pullRequests: [], branches: [], priorities: {}, diskEntries: [], ...input
  });
}

const keys = tasks => tasks.map(task => task.key);

test('numbers match only as whole numbers', () => {
  assert.equal(containsNumber('refs/heads/fix/#4351-x', 4351), true);
  assert.equal(containsNumber('4351', 4351), true);
  assert.equal(containsNumber('fix/4351.log', 4351), true);
  assert.equal(containsNumber('fix/14351-x', 4351), false);
  assert.equal(containsNumber('fix/43510-x', 4351), false);
  assert.equal(containsNumber('release/2.4351', 4351), false);
  assert.deepEqual(findTaskNumbers('4433-db-plus-2909_20261207_4433'), [4433, 2909]);
});

test('states go to their groups and unknown states to active', () => {
  const { groups, openTaskCount } = build({
    openItems: [item(1001, { state: 'Active' }), item(1002), item(1003, { state: 'Waiting' }), item(1004, { state: 'Postponed' }), item(1005, { state: 'Strange' })]
  });
  assert.deepEqual(keys(groups.active), ['1001', '1005']);
  assert.deepEqual(keys(groups.notStarted), ['1002']);
  assert.deepEqual(keys(groups.waiting), ['1003']);
  assert.deepEqual(keys(groups.parked), ['1004']);
  assert.equal(openTaskCount, 5);
});

test('tasks done together become one task with the highest priority and the larger effort', () => {
  const { groups } = build({
    openItems: [item(1001, { title: '[WEB] One' }), item(1002, { title: '[API] Two' })],
    priorities: {
      tasks: {
        1001: { priority: 9, effort: 'S', title: 'High', brief: 'About high', reason: 'Urgent', isSetByHand: true, rankedPriority: 4 },
        1002: { priority: 5, effort: 'M', reason: 'Less urgent' }
      },
      doneTogether: [[1002, 1001]],
      togetherTitles: { '1002+1001': 'Both at once' }
    }
  });
  assert.equal(groups.notStarted.length, 1);
  const [task] = groups.notStarted;
  assert.equal(task.key, '1002+1001');
  assert.deepEqual([task.priority, task.effort, task.title, task.brief, task.reason, task.isPrioritySetByHand, task.rankedPriority], [9, 'M', 'Both at once', '', 'Urgent', true, 5]);
  assert.deepEqual(task.items.map(({ id, title, brief }) => [id, title, brief]), [[1002, 'Two', ''], [1001, 'High', 'About high']]);
  assert.deepEqual(task.repos, ['Api', 'Web']);
  assert.equal(task.onlyRepo, null);
});

test('a joined task without its own title takes the title of its first item', () => {
  for (const togetherTitles of [undefined, null, 'wrong', { '1002+1001': 5 }, { '1001+1002': 'Other order' }]) {
    const tasks = { 1001: { title: 'One' }, 1002: { title: 'Two' } };
    const { groups } = build({ openItems: [item(1001), item(1002)], priorities: { tasks, doneTogether: [[1002, 1001]], togetherTitles } });
    assert.deepEqual([groups.notStarted[0].title, groups.notStarted[0].effort], ['Two', null]);
  }
});

test('a single task carries its title and brief also in its item', () => {
  const tasks = { 1001: { title: 'Plain title', brief: 'Plain brief' } };
  const { groups } = build({ openItems: [item(1001), item(1002, { title: '[API] Raw' })], priorities: { tasks, togetherTitles: { 1001: 'Not for single tasks' } } });
  assert.deepEqual(groups.notStarted.map(task => [task.title, task.brief, task.items[0].title, task.items[0].brief]),
    [['Plain title', 'Plain brief', 'Plain title', 'Plain brief'], ['Raw', '', 'Raw', '']]);
});

test('tasks are not joined when one is closed, in another group, already joined, or the entry is wrong', () => {
  const { groups } = build({
    openItems: [item(1001), item(1002, { state: 'Active' }), item(1003), item(1004), item(1005)],
    priorities: { doneTogether: [[1001, 1002], [1003, 9999], [1004, 1005], [1005, 1001], 'nonsense', [1001, 1001]] }
  });
  assert.deepEqual(keys(groups.notStarted), ['1001', '1003', '1004+1005']);
  assert.deepEqual(keys(groups.active), ['1002']);
});

test('a story with open children is only a parent, but still counts', () => {
  const { groups, openTaskCount } = build({
    openItems: [item(2000, { title: 'Story', children: [2001, 2002] }), item(2001, { parent: 2000 }), item(2100, { children: [2101] }), item(2200, { children: [2201] })],
    otherItems: [item(2002, { state: 'Done' }), item(2101, { state: 'Done' }), item(2201, { state: 'New', assignedTo: 'somebody' })]
  });
  assert.equal(openTaskCount, 4);
  assert.deepEqual(keys(groups.notStarted), ['2001', '2100']);
  assert.deepEqual(groups.notStarted[0].parent, { id: 2000, title: 'Story', url: 'https://devops.example/Org/My%20Project/_workitems/edit/2000' });
  assert.equal(groups.notStarted[1].parent, null);
});

test('a parent of somebody else is looked up', () => {
  const openItems = [item(2001, { parent: 2000 }), item(2002, { children: [2003] })];
  assert.deepEqual(idsToLookUp(openItems, [{ name: '2001-api' }, { name: '1999-api' }]), [2000, 2003, 1999]);
  const { groups } = build({ openItems, otherItems: [item(2000, { title: 'Their story', assignedTo: 'somebody' })] });
  assert.equal(groups.notStarted[0].parent.title, 'Their story');
});

test('title falls back to the DevOps title without its marks', () => {
  const { groups } = build({ openItems: [item(1001, { title: '[API][WEB] Fix [it]' }), item(1002, { title: '[API]' })] });
  assert.equal(groups.notStarted[0].title, 'Fix [it]');
  assert.equal(groups.notStarted[0].items[0].devopsTitle, '[API][WEB] Fix [it]');
  assert.deepEqual(groups.notStarted[0].repos, ['Api', 'Web']);
  assert.equal(groups.notStarted[1].title, '[API]');
  assert.deepEqual([groups.notStarted[0].brief, groups.notStarted[0].reason], ['', '']);
});

test('repos of started work come from real work first, then from the ranking, then from the title mark', () => {
  const priorities = { tasks: { 1001: { repos: ['Lib'] }, 1002: { repos: ['Lib', 'Unknown'] } } };
  const { groups } = build({
    priorities,
    openItems: [item(1001, { title: '[API] a' }), item(1002, { title: '[API] b' }), item(1003, { title: '[API] c' }), item(1004, { title: 'd' }), item(1005, { title: '[API] e', prs: [[LIB, 77]] })]
      .map(started => ({ ...started, fields: { ...started.fields, 'System.State': 'Active' } })),
    branches: [{ repoId: WEB.id, name: 'refs/heads/fix/#1001-web' }, { repoId: API.id, name: 'refs/heads/fix/1001' }, { repoId: LIB.id, name: 'refs/heads/fix/11003' }]
  });
  const repos = Object.fromEntries(groups.active.map(task => [task.key, [task.repos, task.onlyRepo]]));
  assert.deepEqual(repos, {
    1001: [['Api', 'Web'], null], 1002: [['Lib'], 'Lib'], 1003: [['Api'], 'Api'], 1004: [[], null], 1005: [['Lib'], 'Lib']
  });
});

test('a parked branch does not hide the other repos that a not-started task will need', () => {
  const { groups } = build({
    priorities: { tasks: { 1001: { repos: ['Api', 'Lib'] } } },
    openItems: [item(1001), item(1002)],
    branches: [{ repoId: LIB.id, name: 'refs/heads/park/1001' }, { repoId: LIB.id, name: 'refs/heads/park/1002' }]
  });
  assert.deepEqual(groups.notStarted.map(task => [task.repos, task.onlyRepo]), [[['Api', 'Lib'], null], [['Lib'], 'Lib']]);
});

test('active work with branches but without any PR says so', () => {
  const branches = [1001, 1002, 1004].map(id => ({ repoId: API.id, name: `refs/heads/fix/${id}` }));
  const { groups } = build({
    openItems: [item(1001, { state: 'Active' }), item(1002, { state: 'Active', prs: [[API, 77]] }), item(1003, { state: 'Active' }), item(1004)],
    branches
  });
  assert.deepEqual(groups.active.map(task => task.turn), [
    { who: 'none', text: 'Has branches, but no PR yet' }, { who: 'none', text: '' }, { who: 'none', text: '' }
  ]);
  assert.equal(groups.notStarted[0].turn.text, '');
});

test('a PR belongs to the linked task, else to the task in its branch name', () => {
  const { groups } = build({
    openItems: [item(1001, { state: 'Active', prs: [[API, 501]] }), item(1002, { state: 'Active' }),
      item(1003, { state: 'Active', relations: [{ rel: 'Hyperlink', url: 'https://example.com/100%' }] })],
    pullRequests: [pr(501, { branch: 'fix/1002-misleading' }), pr(502, { repo: WEB, branch: 'fix/#1002-x' }), pr(503, { branch: 'fix/11002-x' })]
  });
  const ids = Object.fromEntries(groups.active.map(task => [task.key, task.pullRequests.map(view => view.id)]));
  assert.deepEqual(ids, { 1001: [501], 1002: [502], 1003: [] });
  assert.deepEqual(groups.active[1].repos, ['Web']);
  assert.deepEqual(groups.active[2].turn, { who: 'none', text: '' });
  assert.deepEqual(groups.prsWithoutTask, [{
    id: 503, url: 'https://devops.example/Org/My%20Project/_git/api-repo/pullrequest/503', repo: 'Api', title: 'PR 503',
    branch: 'fix/11002-x', isDraft: false, autoComplete: false, turn: { who: 'you', text: 'Needs you: complete the PR, it is approved' },
    commentsToAnswer: 0, threads: [], report: null
  }]);
});

test('an active task says how far its PRs are, also with linked PRs that are not open any more', () => {
  const linked = (id, status, more = {}) => pr(id, { repo: WEB, status, ...more });
  const stageOf = ({ open = [], links = [], loaded = [], state = 'Active' }) => {
    const { groups } = build({
      openItems: [item(1001, { state, prs: [...open.map(({ pullRequestId }) => [API, pullRequestId]), ...links.map(id => [WEB, id])] })],
      pullRequests: open, linkedPullRequestsOfActive: loaded
    });
    const [task] = [...groups.active, ...groups.notStarted];
    return [task.pullRequestStage, task.otherPullRequests.map(({ id }) => id)];
  };
  const draft = pr(1, { isDraft: true });
  const published = pr(2);
  const merged = linked(10, 'completed');

  assert.deepEqual(stageOf({}), ['none', []]);
  assert.deepEqual(stageOf({ open: [draft] }), ['draft', []]);
  assert.deepEqual(stageOf({ open: [draft, published] }), ['mixed', []]);
  assert.deepEqual(stageOf({ open: [published] }), ['published', []]);
  assert.deepEqual(stageOf({ links: [10], loaded: [merged] }), ['merged', [10]]);
  // A merged PR was published once
  assert.deepEqual(stageOf({ open: [draft], links: [10], loaded: [merged] }), ['mixed', [10]]);
  assert.deepEqual(stageOf({ open: [published], links: [10], loaded: [merged] }), ['published', [10]]);
  assert.deepEqual(stageOf({ links: [11], loaded: [linked(11, 'abandoned')] }), ['none', []]);
  // Opened by somebody else
  assert.deepEqual(stageOf({ links: [12], loaded: [linked(12, 'active', { isDraft: true })] }), ['draft', [12]]);
  // DevOps did not answer for the linked PR, so "none" could be wrong
  assert.deepEqual(stageOf({ links: [13] }), [null, []]);
  assert.deepEqual(stageOf({ open: [published], links: [13] }), ['published', []]);
  assert.deepEqual(stageOf({ state: 'New' }), [null, []]);
});

test('a merged PR of an active task is listed with its link', () => {
  const { groups } = build({
    openItems: [item(1001, { state: 'Active', prs: [[WEB, 10]] })],
    linkedPullRequestsOfActive: [pr(10, { repo: WEB, status: 'completed' })]
  });
  assert.deepEqual(groups.active[0].otherPullRequests, [{
    id: 10, url: 'https://devops.example/Org/My%20Project/_git/web-repo/pullrequest/10', repo: 'Web', title: 'PR 10', isDraft: false, isMerged: true
  }]);
});

test('my PR lists the threads that people wrote, open first, and which of them wait for my answer', () => {
  const ann = { id: 'ann', displayName: 'Ann Lee' };
  const me = { id: ME, displayName: 'Ondra Me' };
  const at = time => ({ publishedDate: `2026-01-0${time}T10:00:00Z` });
  const threads = [
    { id: 1, ...thread('fixed', comment('ann', { author: ann, content: 'Typo.', ...at(1) })) },
    { id: 2, ...thread('active', comment('ann', { author: ann, content: 'Why **this**?\nMore.', ...at(2) })),
      threadContext: { filePath: '/src/Api/Login.cs', rightFileStart: { line: 12 } } },
    { id: 3, ...thread('active', comment('ann', { author: ann, content: 'Add a test.', ...at(1) }), comment(ME, { author: me, content: 'Done.', ...at(3) })) },
    { id: 4, properties: { CodeReviewThreadType: { $value: 'VoteUpdate' } }, ...thread('active', comment('ann', { author: ann, commentType: 'system' })) }
  ];
  const { groups } = build({ openItems: [item(1001, { state: 'Active', prs: [[API, 501]] })], pullRequests: [pr(501, { threads })] });
  const [pullRequest] = groups.active[0].pullRequests;
  assert.equal(pullRequest.commentsToAnswer, 1);
  assert.deepEqual(pullRequest.threads.map(({ id, isResolved, isToAnswer, lastBy }) => [id, isResolved, isToAnswer, lastBy]), [
    [3, false, false, 'Ondra'], [2, false, true, 'Ann'], [1, true, false, 'Ann']
  ]);
  const [, open] = pullRequest.threads;
  assert.deepEqual([open.firstLine, open.file, open.startedBy, open.replies], ['Why this?', { path: 'Api/Login.cs', fullPath: '/src/Api/Login.cs', line: 12 }, 'Ann', 0]);
  assert.match(open.url, /pullrequest\/501\?_a=overview&discussionId=2$/);
  // The whole conversation, for the page that opens the thread
  assert.deepEqual(pullRequest.threads[0].comments.map(({ by, at: time, text }) => [by, time, text]), [
    ['Ann', '2026-01-01T10:00:00Z', 'Add a test.'], ['Ondra', '2026-01-03T10:00:00Z', 'Done.']
  ]);
});

test('turn 1: a draft needs publishing, before anything else', () => {
  const turn = pullRequestTurn(pr(1, { isDraft: true, mergeStatus: 'conflicts', threads: [thread('active', comment('ann'))] }), ME);
  assert.deepEqual(turn, { who: 'you', text: 'Needs you: publish the PR' });
});

test('turn 2: merge conflicts come before comments', () => {
  const turn = pullRequestTurn(pr(1, { mergeStatus: 'conflicts', threads: [thread('active', comment('ann'))] }), ME);
  assert.deepEqual(turn, { who: 'you', text: 'Needs you: solve the merge conflicts' });
});

test('turn 3: only open threads where somebody else wrote last count', () => {
  const threads = [
    thread('active', comment(ME), comment('ann')),
    thread('pending', comment('ann'), comment(ME, { isDeleted: true })),
    thread('active', comment('ann'), comment(ME)),
    thread('fixed', comment('ann')),
    thread('active', comment('ann', { commentType: 'system' })),
    thread(undefined, comment('ann', { commentType: 'system' })),
    { ...thread('active', comment('ann')), isDeleted: true }
  ];
  const reviewers = [reviewer('ann')];
  assert.equal(pullRequestTurn(pr(1, { threads, reviewers }), ME).text, 'Needs you: answer 2 comments');
  assert.equal(pullRequestTurn(pr(1, { threads: threads.slice(0, 1), reviewers }), ME).text, 'Needs you: answer 1 comment');
  assert.deepEqual(pullRequestTurn(pr(1, { threads: threads.slice(2), reviewers }), ME), { who: 'other', text: 'Waits for ann' });
});

test('turn 4: required reviewers count first, optional ones only without them, groups and me never', () => {
  const text = (...reviewers) => pullRequestTurn(pr(1, { reviewers }), ME).text;
  assert.equal(text(reviewer('ann', -5), reviewer('bob', 5), reviewer('cyd'), reviewer('dan', 0, false)), 'Waits for ann, cyd');
  assert.equal(text(reviewer('dan', 0, false), reviewer('team', 0, true, { isContainer: true })), 'Waits for dan');
  assert.equal(text(reviewer('ann', 10), reviewer('dan', 0, false)), 'Needs you: complete the PR, it is approved');
  assert.equal(text(reviewer(ME)), 'Needs you: complete the PR, it is approved');
});

test('turn 5: an approved PR needs merging unless auto-complete does it', () => {
  const reviewers = [reviewer('ann', 10)];
  assert.deepEqual(pullRequestTurn(pr(1, { reviewers }), ME), { who: 'you', text: 'Needs you: complete the PR, it is approved' });
  assert.deepEqual(pullRequestTurn(pr(1, { reviewers, autoCompleteSetBy: {} }), ME), { who: 'none', text: '' });
});

test('the turn of a task prefers me and counts PRs that need the same', () => {
  const draft = pr(1, { isDraft: true });
  const waits = pr(2, { reviewers: [reviewer('ann')] });
  const commented = pr(3, { threads: [thread('active', comment('ann'))] });
  assert.deepEqual(taskTurn([waits, draft], ME), { who: 'you', text: 'Needs you: publish the PR' });
  assert.equal(taskTurn([draft, waits, draft, commented], ME).text, 'Needs you: publish 2 PRs');
  assert.equal(taskTurn([commented, commented], ME).text, 'Needs you: answer 2 comments in 2 PRs');
  assert.deepEqual(taskTurn([pr(4, { autoCompleteSetBy: {} }), waits], ME), { who: 'other', text: 'Waits for ann' });
  assert.deepEqual(taskTurn([], ME), { who: 'none', text: '' });
});

test('tasks are sorted by priority, then effort, then id', () => {
  const tasks = {
    1001: { priority: null, effort: 'XS' }, 1002: { priority: 5, effort: 'L' }, 1003: { priority: 5, effort: 'XS-S' },
    1004: { priority: 9, effort: 'XL' }, 1006: { priority: 5 }, 1007: { priority: 5, effort: 'L' }
  };
  const { groups, withoutPriorityCount } = build({
    priorities: { tasks }, openItems: [1007, 1006, 1005, 1004, 1003, 1002, 1001].map(id => item(id)).concat(item(1008, { state: 'Postponed' }))
  });
  assert.deepEqual(keys(groups.notStarted), ['1004', '1003', '1002', '1007', '1006', '1001', '1005']);
  assert.equal(withoutPriorityCount, 2);
});

test('a broken priorities file does not break the answer', () => {
  for (const priorities of [null, [], {}, { tasks: null, doneTogether: {} }, { tasks: { 1001: 'x' } }, { tasks: { 1001: { priority: 'high', title: 5, repos: 'Api' } } }]) {
    const [task] = build({ openItems: [item(1001)], priorities }).groups.notStarted;
    assert.deepEqual([task.title, task.priority, task.effort], ['Task 1001', null, null]);
  }
});

test('every task shows the own label of the user, also a finished one with files', () => {
  const { groups } = build({
    openItems: [item(1001, { state: 'Active' }), item(1002), item(1003, { state: 'Waiting' }), item(1004, { state: 'Postponed' })],
    otherItems: [item(3001, { state: 'Done' })], diskEntries: [{ name: '3001.log', isRepoCopy: false, branch: null, remoteUrl: null }],
    taskSettings: { 1001: { note: 'a', noteColor: 'green' }, 1002: { note: ' b ', noteColor: 'unknown' }, 1003: { note: 5 }, '1004+1009': { note: 'd' }, 3001: { note: 'keep', noteColor: 'red' } }
  });
  const notes = ['active', 'notStarted', 'waiting', 'parked', 'finishedWithFiles'].map(name => [groups[name][0].note, groups[name][0].noteColor]);
  assert.deepEqual(notes, [['a', 'green'], ['b', 'purple'], ['', 'purple'], ['d', 'purple'], ['keep', 'red']]);
});

test('files of finished tasks are counted, and the branch of a copy wins over its folder name', () => {
  const copy = (name, branch = null, repo = API) => ({ name, isRepoCopy: true, branch, remoteUrl: `https://devops.example/Org/P/_git/${repo.repository}` });
  const file = name => ({ name, isRepoCopy: false, branch: null, remoteUrl: null });
  const { groups } = build({
    openItems: [item(1001)],
    otherItems: [item(3001, { state: 'Done', title: '[WEB] Old' }), item(3002, { state: 'Closed', title: '[WEB] Older' }),
      item(3003, { state: 'Done', assignedTo: 'somebody' }), item(3004, { state: 'New' })],
    diskEntries: [copy('3001-api', 'fix/#3001-x'), copy('3001-reused', 'fix/1001-y'), copy('1001-old', 'fix/3001-z', LIB), file('3001-build.log'),
      file('3002.txt'), copy('3002-main'), copy('streams-web', 'feature/#3002-x', WEB), copy('no-number', 'fix/other'), file('notes.txt'), file('3003.log'), file('3004.log'), file('1001-plus-3001.log'), file('9999.log')]
  });
  assert.deepEqual(groups.finishedWithFiles, [
    { id: 3002, url: 'https://devops.example/Org/My%20Project/_workitems/edit/3002', title: 'Older', onlyRepo: 'Web', note: '', noteColor: 'purple', repoCopies: 2, otherFiles: 1 },
    { id: 3001, url: 'https://devops.example/Org/My%20Project/_workitems/edit/3001', title: 'Old', onlyRepo: null, note: '', noteColor: 'purple', repoCopies: 2, otherFiles: 1 }
  ]);
});

test('the news of a task is the newest comment that somebody else wrote in its PRs', () => {
  const at = time => ({ publishedDate: `2026-01-03T${time}:00Z` });
  const threads = [
    thread('active', comment('ann', { ...at('10:00'), author: { id: 'ann', displayName: 'Ann Surname' } }), comment(ME, at('12:00'))),
    thread('fixed', comment('bob', { ...at('11:00'), author: { id: 'bob', displayName: 'Bob Surname' } })),
    { status: 'active', comments: [comment('bot', { ...at('13:00'), commentType: 'system', author: { id: 'bot', displayName: 'Bot' } })] }
  ];
  const { groups } = build({
    openItems: [item(1001, { state: 'Active', prs: [[API, 7]] }), item(1002, { state: 'Active' })],
    pullRequests: [pr(7, { threads })]
  });
  const byKey = Object.fromEntries(groups.active.map(task => [task.key, [task.newsAt, task.newsBy]]));
  assert.deepEqual(byKey, { 1001: ['2026-01-03T11:00:00Z', 'Bob'], 1002: [null, null] });
});
