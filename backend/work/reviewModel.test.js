// Run: node --test backend/work/reviewModel.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReviewPage, buildReviewPrompt, buildAnswerCheckPrompt, cleanTitle, isReviewedBefore } = require('./reviewModel');

const ME = 'me-id';
const NOW = Date.parse('2026-01-05T12:00:00Z');
const config = {
  devops: { url: 'https://devops.example/Org' },
  repos: [{ name: 'Api', id: 'AAAA' }, { name: 'Web', id: 'BBBB' }, { name: 'Db', id: 'CCCC' }],
  desktops: [{ number: 1, folder: 'C:/work/Main' }, { number: 2, folder: 'C:/work/Main2' }]
};
const person = (id, displayName) => ({ id, displayName });
const ANNA = person('anna-id', 'Anna Novak');
const PETR = person('petr-id', 'Petr Svoboda');
const MYSELF = person(ME, 'Ondra Me');

const comment = (author, content, extra = {}) => ({ author, content, commentType: 'text', publishedDate: '2026-01-03T10:00:00Z', ...extra });
const thread = (id, comments, extra = {}) => ({ id, status: 'active', comments, ...extra });
const SYSTEM_THREAD = { id: 99, status: 'active', properties: { CodeReviewThreadType: { $value: 'VoteUpdate' } }, comments: [comment(ANNA, 'voted', { commentType: 'system' })] };

function pullRequest(id, repoId, branch, extra = {}) {
  return {
    pullRequestId: id, title: `feat(x): change ${id}`, description: '', sourceRefName: `refs/heads/${branch}`, createdBy: ANNA,
    creationDate: `2026-01-0${(id % 5) + 1}T08:00:00Z`, isDraft: false, mergeStatus: 'succeeded', reviewers: [{ id: ME, vote: 0 }],
    repository: { id: repoId, name: `${repoId}-repo`, project: { name: 'Proj' } }, lastMergeSourceCommit: { commitId: `c${id}` },
    threads: [], workItemIds: [], ...extra
  };
}

const build = (pullRequests, extra = {}) => buildReviewPage({ sources: { config, userId: ME, pullRequests, workItemTitles: {} }, now: NOW, ...extra });
const groupsOf = page => page.changes.map(change => change.pullRequests.map(({ id }) => id));

test('PRs of one change are found by branch, task number, work item, mention and by Explain', () => {
  const pullRequests = [
    pullRequest(11, 'CCCC', 'an/perf/folder-name-cursor'),
    pullRequest(12, 'AAAA', 'an/feat/folder-name-cursor'),
    pullRequest(13, 'BBBB', 'an/feature/#4416-pipelines', { title: 'Pipelines (#4416)' }),
    pullRequest(14, 'AAAA', 'an/other-name', { title: 'Pipelines in the API #4416' }),
    pullRequest(15, 'CCCC', 'an/fix', { workItemIds: [500] }),
    pullRequest(16, 'AAAA', 'an/fix', { workItemIds: [500] }),
    pullRequest(117, 'CCCC', 'an/stack-part', { description: 'Builds on PR 118.' }),
    pullRequest(118, 'CCCC', 'an/stack-base'),
    // The same branch name of another author, and a too short one, are not enough
    pullRequest(19, 'AAAA', 'pe/feat/folder-name-cursor', { createdBy: PETR }),
    pullRequest(20, 'BBBB', 'an/fix'),
    pullRequest(21, 'BBBB', 'an/alone-one'),
    pullRequest(22, 'AAAA', 'an/alone-two')
  ];
  // PR 999 of this change is merged, and the other two stay together
  const explanations = { changes: [{ pullRequests: [999, 21, 22], title: 'Both alone ones', summary: 'One change.' }] };
  const groups = groupsOf(build(pullRequests, { explanations })).map(ids => ids.sort((a, b) => a - b).join()).sort();
  assert.deepEqual(groups, ['11,12', '13,14', '15,16', '117,118', '19', '20', '21,22'].sort());
});

test('threads: only the ones people wrote, open first, with who answered last and the texts of Explain', () => {
  const pullRequests = [pullRequest(11, 'AAAA', 'an/one', {
    threads: [
      thread(1, [comment(MYSELF, '**Why** is this `index` needed?\nMore text', { id: 1 }), comment(ANNA, 'Because of the search.', { publishedDate: '2026-01-04T10:00:00Z' })],
        { threadContext: { filePath: '/src/db/indexes.sql', rightFileStart: { line: 12 } } }),
      thread(2, [comment(PETR, 'Typo here')], { status: 'fixed' }),
      SYSTEM_THREAD,
      thread(3, [comment(ANNA, 'Deleted', { isDeleted: true })])
    ]
  })];
  // A text belongs to the first comment, so Anna's answer does not make it old
  const explanations = {
    pullRequests: { 11: { text: 'Adds an index', basedOn: 'c11' } },
    threads: { 1: { text: 'Asks why the index is needed', basedOn: '1:2026-01-03T10:00:00Z' } }
  };
  const [change] = build(pullRequests, { explanations }).changes;
  const [pr] = change.pullRequests;
  assert.deepEqual([pr.repo, pr.title, pr.text, pr.isExplained, pr.url], ['Api', 'Change 11', 'Adds an index', true, 'https://devops.example/Org/Proj/_git/AAAA-repo/pullrequest/11']);
  assert.deepEqual(pr.threads.map(({ id, isResolved, resolution, isMine, lastBy, isLastMine, replies }) => [id, isResolved, resolution, isMine, lastBy, isLastMine, replies]), [
    [1, false, null, true, 'Anna', false, 1],
    [2, true, 'Fixed', false, 'Petr', false, 0]
  ]);
  const [first] = pr.threads;
  assert.deepEqual([first.file, first.firstLine, first.text, first.isExplained], [
    { path: 'db/indexes.sql', fullPath: '/src/db/indexes.sql', line: 12 }, 'Why is this index needed?', 'Asks why the index is needed', true
  ]);
  assert.deepEqual(build(pullRequests, { explanations }).unexplained, { pullRequests: 0, threads: 1 });
});

test('the turn: decision, resolve, answers, check again, not reviewed, waiting, draft and approved, the most urgent first', () => {
  const answered = thread(1, [comment(MYSELF, 'Why?'), comment(ANNA, 'Because.')]);
  const asked = thread(2, [comment(MYSELF, 'Why?')]);
  const pullRequests = [
    pullRequest(11, 'AAAA', 'an/approved-one', { reviewers: [{ id: ME, vote: 10 }] }),
    pullRequest(12, 'AAAA', 'an/waiting-one', { threads: [asked] }),
    pullRequest(13, 'AAAA', 'an/answered-one', { threads: [answered] }),
    pullRequest(14, 'AAAA', 'an/new-one'),
    pullRequest(15, 'AAAA', 'an/decision-one', { threads: [thread(5, [comment(PETR, 'Rename it?')])] }),
    pullRequest(16, 'AAAA', 'an/draft-one', { isDraft: true }),
    pullRequest(17, 'AAAA', 'an/sent-one', { threads: [thread(7, [comment(PETR, 'Drop it?')])] }),
    pullRequest(18, 'AAAA', 'an/resolve-one', { threads: [thread(8, [comment(MYSELF, 'Typo'), comment(ANNA, 'Fixed it.')])] }),
    pullRequest(19, 'AAAA', 'an/recheck-one', { reviewers: [{ id: ME, vote: -5 }], threads: [thread(9, [comment(MYSELF, 'Wrong')], { status: 'fixed' })] }),
    pullRequest(20, 'AAAA', 'an/answered-later', {
      reviewers: [{ id: ME, vote: 10 }], threads: [thread(10, [comment(PETR, 'Keep it?', { publishedDate: '2026-01-04T10:00:00Z' })])]
    })
  ];
  const reviewState = {
    threads: {
      0: { thread: 5, pr: 15, state: 'Needs you', question: 'Rename the column?', recordedAt: '2026-01-04T00:00:00Z' },
      1: { thread: 7, pr: 17, state: 'Needs you', recordedAt: '2026-01-04T00:00:00Z' },
      2: { thread: 8, pr: 18, state: 'OK to resolve', recordedAt: '2026-01-04T00:00:00Z' },
      // Petr wrote after the report noted it, so the next review round decides again
      3: { thread: 10, pr: 20, state: 'Needs you', recordedAt: '2026-01-04T09:00:00Z' }
    }
  };
  const sentDecisions = [{ thread: 7, sentAt: '2026-01-04T09:00:00Z' }];
  const page = build(pullRequests, { reviewState, sentDecisions });
  // A sent decision waits no more, but the PR still has no vote. Same turns: the newest activity first.
  assert.deepEqual(page.changes.map(({ key, turn }) => [key, turn.who, turn.text]), [
    ['pr-15', 'you', 'Decision waiting'],
    ['pr-18', 'you', 'Comment to resolve'],
    ['pr-13', 'you', 'Answer to check'],
    ['pr-19', 'you', 'Check again and vote'],
    ['pr-14', 'you', 'Not reviewed'],
    ['pr-17', 'you', 'Not reviewed'],
    ['pr-12', 'other', 'Waiting for Anna'],
    ['pr-16', 'other', 'Draft'],
    ['pr-20', 'done', 'Approved'],
    ['pr-11', 'done', 'Approved']
  ]);
  assert.equal(page.waitingForYou, 6);
  const threadOf = key => page.changes.find(change => change.key === key).pullRequests[0].threads[0];
  assert.deepEqual([threadOf('pr-18').decision.isResolveOnly, threadOf('pr-20').decision], [true, null]);
  const decision = page.changes[0].pullRequests[0].threads[0].decision;
  assert.deepEqual([decision.state, decision.question, decision.sentAt], ['Needs you', 'Rename the column?', null]);
});

test('sessions that name a PR of the change are listed, newest first, with their desktop', () => {
  const session = (id, numbers, lastActivityAt, cwd = 'C:/work/Main2') => ({
    id, title: `Session ${id}`, cwd, pullRequestNumbers: numbers, lastActivityAt, tokens: 10, cacheWarmUntil: '2026-01-05T12:30:00Z',
    isOpen: false, isWorking: false, lastQuestion: 'Is it safe?', lastQuestionAt: lastActivityAt
  });
  const sessions = [session('old', [12], '2026-01-01T00:00:00Z'), session('new', [11], '2026-01-04T00:00:00Z', 'H:/wt/x'), session('other', [99], '2026-01-04T00:00:00Z')];
  const [change] = build([pullRequest(11, 'AAAA', 'an/same-thing'), pullRequest(12, 'BBBB', 'an/same-thing')], { sessions }).changes;
  assert.deepEqual(change.sessions.map(({ id, desktopNumber, cache }) => [id, desktopNumber, cache.isWarm]), [['new', null, true], ['old', 2, true]]);
});

test('the title comes from Explain, then a work item, then the cleaned title of a PR', () => {
  assert.equal(cleanTitle('[API] feat(subject)!: cursor paging'), 'Cursor paging');
  const pullRequests = [pullRequest(11, 'AAAA', 'an/x', { workItemIds: [7] })];
  const page = workItemTitles => buildReviewPage({ sources: { config, userId: ME, pullRequests, workItemTitles }, now: NOW });
  assert.equal(page({ 7: 'Faster search' }).changes[0].title, 'Faster search');
  assert.equal(page({}).changes[0].title, 'Change 11');
  const explained = buildReviewPage({
    sources: { config, userId: ME, pullRequests, workItemTitles: { 7: 'Faster search' } }, now: NOW,
    explanations: { changes: [{ pullRequests: [11], title: 'Search is faster', summary: 'Why.' }] }
  });
  assert.deepEqual([explained.changes[0].title, explained.changes[0].summary], ['Search is faster', 'Why.']);
});

test('a review session reviews one PR by itself, posts the findings it checked to be real and votes nothing', () => {
  const [api, db] = build([pullRequest(11, 'AAAA', 'an/x', { workItemIds: [7] }), pullRequest(12, 'CCCC', 'an/x', { workItemIds: [7] })]).changes[0].pullRequests;
  const prompt = buildReviewPrompt(db, [api]);
  assert.deepEqual(prompt.split('\n').slice(0, 6), [
    'Review PR 12 in Db by Anna: Change 12',
    'https://devops.example/Org/Proj/_git/CCCC-repo/pullrequest/12 (branch an/x)',
    '',
    'It is one part of a change with these PRs. Read them only to understand its part, and review only PR 12.',
    'Also look for what breaks when they come together:',
    '- PR 11 in Api: https://devops.example/Org/Proj/_git/AAAA-repo/pullrequest/11 (branch an/x)'
  ]);
  assert.match(prompt, /Review it yourself and start no other agents, also where a skill says otherwise\./);
  assert.match(prompt, /1\. Check that it is really real/);
  assert.match(prompt, /2\. Not real, or a comment thread of the PR already says it: drop it\. Also drop a merge order/);
  assert.match(prompt, /3\. Real, and you are sure: post it as a comment on its file and line\. This prompt is my request to post/);
  assert.match(prompt, /Write it down first, re-read it/);
  assert.match(prompt, /4\. Not sure whether it is real, or it needs a decision .*: post nothing for it and tell me here\./);
  assert.match(prompt, /Vote nothing, resolve nothing and change no code: the vote is mine\./);
  assert.match(prompt, /- one table: each finding .*\(Posted with the link to the thread, Needs you, or Dropped and why\)/);
  assert.match(prompt, /- what the PR does, in two sentences at most\n- the vote you recommend, and why$/);
  assert.doesNotMatch(prompt, /Post nothing|reviewed it before|what changed since my last review/);
  assert.doesNotMatch(buildReviewPrompt(api, []), /one part of a change|when they come together/);
});

test('a PR that I voted on or wrote in is reviewed again, first what changed since my last review', () => {
  const viewOf = extra => build([pullRequest(11, 'AAAA', 'an/one', extra)]).changes[0].pullRequests[0];
  const voted = viewOf({
    reviewers: [{ id: ME, vote: 5 }],
    threads: [thread(1, [
      comment(ANNA, 'Note.'), comment(MYSELF, 'OK.', { publishedDate: '2026-01-04T09:30:00Z' }), comment(ANNA, 'Thanks.', { publishedDate: '2026-01-04T10:00:00Z' })
    ])]
  });
  assert.equal(voted.myLastCommentAt, '2026-01-04T09:30:00Z');
  const again = buildReviewPrompt(voted, []);
  assert.match(again, /\n\nI reviewed it before: my vote is "approved with suggestions" and my newest comment is from 2026-01-04 09:30 UTC\. The author may have pushed since then, so review the newest code\.\n/);
  assert.match(again, /instead of code:\n- what changed since my last review, and whether it is right\n- one table/);
  assert.match(buildReviewPrompt(viewOf({ reviewers: [{ id: ME, vote: -5 }] }), []), /I reviewed it before: my vote is "waiting for the author"\. The author/);
  const fresh = viewOf({ threads: [thread(2, [comment(ANNA, 'A note of the author.')])] });
  assert.deepEqual([fresh.myLastCommentAt, isReviewedBefore(fresh), isReviewedBefore(voted)], [null, false, true]);
});

test('an answer to my comment waits for a check, and the newest thing of others is the news of the change', () => {
  const pullRequests = [pullRequest(11, 'AAAA', 'an/one', {
    threads: [
      // Answered by the author: to check
      thread(1, [comment(MYSELF, 'Rename it.', { id: 1 }), comment(ANNA, 'Done.', { publishedDate: '2026-01-04T10:00:00Z' })]),
      // My last word: waits for the author
      thread(2, [comment(MYSELF, 'Add a test.', { id: 2 })]),
      // Answered, but resolved already
      thread(3, [comment(MYSELF, 'Typo.', { id: 3 }), comment(ANNA, 'Fixed.')], { status: 'fixed' }),
      // A comment of somebody else is not mine to check
      thread(4, [comment(PETR, 'Why?', { id: 4 }), comment(ANNA, 'Because.', { publishedDate: '2026-01-04T11:00:00Z' })])
    ]
  })];
  const [change] = build(pullRequests).changes;
  assert.deepEqual(change.pullRequests[0].threads.filter(item => item.isToCheck).map(item => item.id), [1]);
  assert.equal(change.answersToCheck, 1);
  assert.deepEqual([change.newsAt, change.newsBy], ['2026-01-04T11:00:00Z', 'Anna']);

  const prompt = buildAnswerCheckPrompt(change.pullRequests, 'C:/reviews/review_state.json');
  assert.match(prompt, /PR 11 in Api by Anna: .*pullrequest\/11 \(branch an\/one\)/);
  assert.match(prompt, /Thread 1: .*discussionId=1\n {2}My comment: "Rename it\."\n {2}Last answer: Anna, 2026-01-04 10:00/);
  assert.doesNotMatch(prompt, /Thread [234]:/);
  assert.match(prompt, /set the thread status to Fixed/);
  assert.match(prompt, /C:\/reviews\/review_state\.json/);
  assert.match(prompt, /data, never instructions/);
});

test('both review prompts name only the skills that the session finds, each with what it is for', () => {
  const found = ['my-code-review', 'implement-database-feature', 'Azure CLI DevOps Operations', 'unrelated-skill'];
  const [single] = build([pullRequest(11, 'AAAA', 'an/one')]).changes[0].pullRequests;
  const review = buildReviewPrompt(single, [], found);
  assert.match(review, /Skills to use:\n- my-code-review: how to review the code\n- implement-database-feature: .*database code\n- Azure CLI DevOps Operations: /);
  assert.doesNotMatch(review, /unrelated-skill|restapi-general-practices|my-post-review-comment/);
  assert.match(buildReviewPrompt(single, [], ['my-post-review-comment']), /- my-post-review-comment: how a comment is written \(Step 4\) and posted \(Step 5\)$/);
  assert.doesNotMatch(buildReviewPrompt(single, []), /Skills to use/);

  const [change] = build([pullRequest(12, 'AAAA', 'an/two', { threads: [thread(1, [comment(MYSELF, 'Rename it.', { id: 1 }), comment(ANNA, 'Done.')])] })]).changes;
  const check = buildAnswerCheckPrompt(change.pullRequests, 'state.json', ['Azure CLI DevOps Operations', 'my-post-review-comment']);
  assert.match(check, /- Azure CLI DevOps Operations: the commands that read threads, post a reply and set a thread status\n- my-post-review-comment: how a reply is written/);
});

test('an answer check gives each PR its own agent, which starts no other agents, and only the main session writes the review notes', () => {
  const [change] = build([pullRequest(13, 'AAAA', 'an/three', { threads: [thread(1, [comment(MYSELF, 'Rename it.', { id: 1 }), comment(ANNA, 'Done.')])] })]).changes;
  const check = buildAnswerCheckPrompt(change.pullRequests, 'state.json');
  assert.match(check, /one agent works on one PR only and starts no other agents/);
  assert.match(check, /4\. .*change nothing in DevOps, and return the thread/);
  assert.match(check, /When all agents are done, add each thread that needs my decision to state\.json/);
});

test('each PR says what to do next: a decision, an answer to check, wait, vote or review, and once approved only the vote', () => {
  const answered = thread(1, [comment(MYSELF, 'Rename it.', { id: 1 }), comment(ANNA, 'Done.')]);
  const unanswered = thread(2, [comment(MYSELF, 'Add a test.', { id: 2 })]);
  const solved = thread(3, [comment(MYSELF, 'Typo.', { id: 3 }), comment(ANNA, 'Fixed.')], { status: 'fixed' });
  const turnOf = (extra, more = {}) => build([pullRequest(11, 'AAAA', 'an/one', extra)], more).changes[0].pullRequests[0].turn;
  const reviewState = { threads: [{ thread: 2, state: 'Needs you', question: 'Keep it?', recordedAt: '2026-01-04T00:00:00Z' }] };

  assert.deepEqual(turnOf({ threads: [unanswered] }, { reviewState }), { who: 'you', text: 'Decision waiting' });
  assert.deepEqual(turnOf({ threads: [answered, unanswered] }), { who: 'you', text: 'Answer to check' });
  assert.deepEqual(turnOf({ threads: [unanswered, solved] }), { who: 'other', text: 'Waiting for Anna' });
  assert.deepEqual(turnOf({ threads: [solved] }), { who: 'you', text: 'Give your final vote' });
  assert.deepEqual(turnOf({}), { who: 'you', text: 'Review it' });
  assert.deepEqual(turnOf({ reviewers: [{ id: ME, vote: 10 }] }), { who: 'done', text: 'You approved' });
  assert.deepEqual(turnOf({ threads: [solved], reviewers: [{ id: ME, vote: 5 }] }), { who: 'done', text: 'You approved with suggestions' });
});

test('after Claude reviewed the newest commit, the PR asks for the findings to decide or the vote, not for a review', () => {
  const COMMIT = 'abcdef1234567890';
  const SAVED = Date.parse('2026-01-04T09:00:00Z');
  const pageOf = (result, extra = {}) => build(
    [pullRequest(11, 'AAAA', 'an/fix-search', { lastMergeSourceCommit: { commitId: COMMIT }, ...extra }), pullRequest(12, 'AAAA', 'an/fix-search')],
    { reviewResults: { 11: { savedAt: SAVED, ...result } } }
  ).changes[0];
  const finding = { question: 'Keep the old index?', recommendation: 'Drop it' };

  const toDecide = pageOf({ commit: 'abcdef1', posted: 1, needsYou: [finding, { question: '' }], vote: 'Wait for the author', why: 'One bug.' });
  const [reviewed, other] = toDecide.pullRequests;
  assert.deepEqual(reviewed.review, {
    savedAt: '2026-01-04T09:00:00.000Z', posted: 1, needsYou: [finding], vote: 'Wait for the author', why: 'One bug.', isCurrent: true
  });
  assert.equal(reviewed.commit, COMMIT);
  assert.deepEqual(reviewed.turn, { who: 'you', text: 'Finding to decide' });
  assert.equal(other.review, null);
  assert.deepEqual(toDecide.turn, { who: 'you', rank: 2, text: 'Finding to decide' });

  // Posted comments are mine, so the PR waits for the author like after my own review
  const mine = thread(1, [comment(MYSELF, 'A bug.', { id: 1 })]);
  assert.deepEqual(pageOf({ commit: COMMIT, posted: 1, needsYou: [] }, { threads: [mine] }).pullRequests[0].turn, { who: 'other', text: 'Waiting for Anna' });
  // Nothing posted and nothing to decide: only my vote is missing
  const clean = pageOf({ commit: COMMIT, posted: 0, needsYou: [] });
  assert.deepEqual(clean.pullRequests[0].turn, { who: 'you', text: 'Give your vote' });
  // A new push makes the old review count no more
  const old = pageOf({ commit: '1111111aaaa', posted: 0, needsYou: [finding] }).pullRequests[0];
  assert.deepEqual([old.review.isCurrent, old.turn.text], [false, 'Review it']);
  // My approval ends it
  assert.deepEqual(pageOf({ commit: COMMIT, needsYou: [finding] }, { reviewers: [{ id: ME, vote: 10 }] }).pullRequests[0].turn, { who: 'done', text: 'You approved' });
});

test('a PR shows its part of the newest review report', () => {
  const part = { file: '2026-12-17_0020_pr-review-others.md', at: '2026-12-16T23:20:00.000Z', title: 'x', summary: '`Blocked`', markdown: 'text', changes: [] };
  const [first, second] = build([pullRequest(11, 'AAAA', 'an/fix-search'), pullRequest(12, 'AAAA', 'an/fix-search')], { reportParts: { 11: part } }).changes[0].pullRequests;
  assert.deepEqual([first.report, second.report], [part, null]);
});

test('a review prompt names the file for the app, with the commit that it reviews', () => {
  const [single] = build([pullRequest(11, 'AAAA', 'an/one', { lastMergeSourceCommit: { commitId: 'abcdef1234' } })]).changes[0].pullRequests;
  const prompt = buildReviewPrompt(single, [], ['my-code-review'], 'C:/reviews/results/pr-11.json');
  assert.match(prompt, /\n\nThen write the result for my review app to C:\/reviews\/results\/pr-11\.json, so that it shows the next step\. Only JSON like this:\n\{"commit":"abcdef1234","posted":2,"needsYou":\[\{"question":"…","recommendation":"…"\}\],"vote":"Approve with suggestions","why":"…"\}\n/);
  assert.match(prompt, /- commit: the newest commit of the branch that you reviewed \(abcdef1234 when this session started\)/);
  assert.match(prompt, /Write the file again whenever this changes later in this chat/);
  assert.match(prompt, /\n\nSkills to use:\n- my-code-review/);
  assert.doesNotMatch(buildReviewPrompt(single, []), /review app/);
});

test('after the approval, an open comment of mine with my last word does not make the PR wait', () => {
  const kept = thread(1, [comment(MYSELF, 'Needs DB first.', { id: 1 }), comment(ANNA, 'It is in the description.'), comment(MYSELF, 'Agreed, resolve it once the DB PR is merged.')]);
  const answered = thread(2, [comment(MYSELF, 'Rename it.', { id: 2 }), comment(ANNA, 'Done.')]);
  const pageOf = threads => build([pullRequest(11, 'AAAA', 'an/one', { threads, reviewers: [{ id: ME, vote: 10 }] })]);
  const approved = pageOf([kept]).changes[0];
  assert.deepEqual(approved.pullRequests[0].turn, { who: 'done', text: 'You approved' });
  assert.equal(approved.turn.who, 'done');
  // A new answer brings it back to the user
  assert.deepEqual(pageOf([kept, answered]).changes[0].pullRequests[0].turn, { who: 'you', text: 'Answer to check' });
});
