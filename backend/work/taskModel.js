// Pure functions: they turn raw DevOps answers, priorities and folder names into the page's answer.
const { GROUP_NAMES, groupOfState, joinItems, keyOf, noteOf, noteColorOf, settingsOf } = require('./taskKeys');
const {
  firstName, textComments, humanThreads, isResolved, resolutionOf, fileOf, firstLineOf, threadUrl, toCommentViews, byOpenThenNewest
} = require('./prThreads');

const EFFORT_ORDER = ['XS', 'XS-S', 'S', 'S-M', 'M', 'L', 'L-XL', 'XL'];
const APPROVED_VOTE = 5;
const NO_TURN = { who: 'none', text: '' };
const NO_PULL_REQUEST_YET = { who: 'none', text: 'Has branches, but no PR yet' };
const TITLE_MARKS = /^\s*(?:\[[^\]]+\]\s*)+/;

// ---------- numbers in names ----------

// 4351 must not match 14351 or the version 2.4351
function containsNumber(text, number) {
  // The page is built for every request, and the first check is much faster than a regular expression
  return text.includes(number) && new RegExp(`(?<!\\d|\\d\\.)${number}(?!\\d|\\.\\d)`).test(text);
}

function findTaskNumbers(text) {
  return [...new Set((text.match(/(?<!\d|\d\.)\d{4}(?!\d|\.\d)/g) || []).map(Number))];
}

// "PR 2961", "PR #2961", ".../pullrequest/2961" and "!2961"
const PULL_REQUEST_NUMBER = /\bPR\s*#?(\d{3,6})\b|pullrequest\/(\d{3,6})\b|(?:^|\s)!(\d{3,6})\b/gi;

function findPullRequestNumbers(text) {
  return [...new Set([...String(text || '').matchAll(PULL_REQUEST_NUMBER)].map(match => Number(match[1] || match[2] || match[3])))];
}

// ---------- work items ----------

function relatedIds(item, relationName) {
  return (item.relations || [])
    .filter(relation => relation.rel === `System.LinkTypes.Hierarchy-${relationName}`)
    .map(relation => Number(relation.url.split('/').pop()));
}

const childIds = item => relatedIds(item, 'Forward');
const parentId = item => relatedIds(item, 'Reverse')[0] || null;

function linkedPullRequests(item) {
  return (item.relations || [])
    .filter(relation => relation.rel === 'ArtifactLink')
    .map(relation => relation.url.replace(/%2f/gi, '/').match(/^vstfs:\/\/\/Git\/PullRequestId\/[^/]+\/([^/]+)\/(\d+)$/i))
    .filter(Boolean)
    .map(match => ({ repoId: match[1].toLowerCase(), id: Number(match[2]) }));
}

function workItemUrl(devopsUrl, item) {
  return `${devopsUrl}/${encodeURIComponent(item.fields['System.TeamProject'])}/_workitems/edit/${item.id}`;
}

function titleWithoutMarks(title) {
  return title.replace(TITLE_MARKS, '').trim() || title;
}

function reposFromTitle(title, repos) {
  const marks = ((title.match(TITLE_MARKS) || [''])[0].match(/[^[\]]+/g) || []).map(mark => mark.trim().toUpperCase());
  return repos.filter(repo => repo.titleMark && marks.includes(repo.titleMark.toUpperCase())).map(repo => repo.name);
}

// ---------- repos ----------

function inConfigOrder(names, repos) {
  return repos.map(repo => repo.name).filter(name => names.includes(name));
}

const onlyOne = names => (names.length === 1 ? names[0] : null);

function repoNameById(repoId, repos) {
  const repo = repos.find(candidate => candidate.id.toLowerCase() === repoId.toLowerCase());
  return repo ? repo.name : null;
}

function repoNameByRemoteUrl(remoteUrl, repos) {
  const repositoryName = (remoteUrl || '').split('/').pop().toLowerCase();
  const repo = repos.find(candidate => encodeURIComponent(candidate.repository).toLowerCase() === repositoryName);
  return repo ? repo.name : null;
}

function reposOfBranches(number, branches, repos) {
  return branches.filter(branch => containsNumber(branch.name, number)).map(branch => repoNameById(branch.repoId, repos));
}

// ---------- whose turn it is ----------

// An open thread where somebody else wrote last waits for the user's answer
function waitsForAnswer(thread, userId) {
  if (thread.isDeleted || !['active', 'pending'].includes(thread.status)) return false;
  const written = writtenComments(thread);
  return written.length > 0 && written[written.length - 1].author.id !== userId;
}

const countCommentsToAnswer = (threads, userId) => threads.filter(thread => waitsForAnswer(thread, userId)).length;

const writtenComments = thread => thread.comments.filter(comment => comment.commentType !== 'system' && !comment.isDeleted);

// The newest comment that somebody else wrote in the task's PRs. The page marks the task as new until it is opened.
function findNews(pullRequests, userId) {
  const comments = pullRequests.flatMap(pullRequest => (pullRequest.threads || []).filter(thread => !thread.isDeleted))
    .flatMap(writtenComments)
    .filter(comment => comment.author.id !== userId)
    .map(comment => ({ at: comment.lastUpdatedDate || comment.publishedDate, by: comment.author.displayName.trim().split(/\s+/)[0] }))
    .filter(({ at }) => at)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return comments[0] || null;
}

function firstNamesOfMissingReviewers(reviewers, userId) {
  const people = reviewers.filter(reviewer => !reviewer.isContainer && reviewer.id !== userId);
  const required = people.filter(reviewer => reviewer.isRequired);
  return (required.length ? required : people)
    .filter(reviewer => reviewer.vote < APPROVED_VOTE)
    .map(reviewer => reviewer.displayName.trim().split(/\s+/)[0]);
}

// The order of the checks is the order in which the user has to solve them
function pullRequestNeed(pullRequest, userId) {
  if (pullRequest.isDraft) return { who: 'you', kind: 'publish' };
  if (pullRequest.mergeStatus === 'conflicts') return { who: 'you', kind: 'conflicts' };
  const comments = countCommentsToAnswer(pullRequest.threads || [], userId);
  if (comments) return { who: 'you', kind: 'answer', comments };
  const names = firstNamesOfMissingReviewers(pullRequest.reviewers || [], userId);
  if (names.length) return { who: 'other', kind: 'review', names };
  return pullRequest.autoCompleteSetBy ? { who: 'none' } : { who: 'you', kind: 'merge' };
}

function describeNeed(need, pullRequestCount = 1) {
  const several = pullRequestCount > 1;
  switch (need.kind) {
    case 'publish': return several ? `Needs you: publish ${pullRequestCount} PRs` : 'Needs you: publish the PR';
    case 'conflicts': return `Needs you: solve the merge conflicts${several ? ` in ${pullRequestCount} PRs` : ''}`;
    case 'answer': return `Needs you: answer ${need.comments} comment${need.comments === 1 ? '' : 's'}${several ? ` in ${pullRequestCount} PRs` : ''}`;
    case 'review': return `Waits for ${need.names.join(', ')}`;
    // In this team the author completes the PR, so an approved PR without auto-complete waits for the user
    case 'merge': return several ? `Needs you: complete ${pullRequestCount} approved PRs` : 'Needs you: complete the PR, it is approved';
    default: return '';
  }
}

function pullRequestTurn(pullRequest, userId) {
  const need = pullRequestNeed(pullRequest, userId);
  return { who: need.who, text: describeNeed(need) };
}

function taskTurn(pullRequests, userId) {
  const needs = pullRequests.map(pullRequest => pullRequestNeed(pullRequest, userId));
  const firstMine = needs.find(need => need.who === 'you');
  if (firstMine) {
    const same = needs.filter(need => need.kind === firstMine.kind);
    const comments = same.reduce((sum, need) => sum + (need.comments || 0), 0);
    return { who: 'you', text: describeNeed({ ...firstMine, comments }, same.length) };
  }
  const firstOther = needs.find(need => need.who === 'other');
  return firstOther ? { who: 'other', text: describeNeed(firstOther) } : NO_TURN;
}

// ---------- pull requests ----------

// One comment thread of the user's own PR, for the list under the PR
function toThreadView(thread, pullRequestUrl, userId) {
  const comments = textComments(thread);
  const [first] = comments;
  const last = comments[comments.length - 1];
  return {
    id: thread.id,
    url: threadUrl(pullRequestUrl, thread.id),
    isResolved: isResolved(thread),
    resolution: resolutionOf(thread),
    file: fileOf(thread),
    startedBy: firstName(first.author.displayName),
    isMine: first.author.id === userId,
    replies: comments.length - 1,
    lastBy: firstName(last.author.displayName),
    isLastMine: last.author.id === userId,
    lastAt: last.lastUpdatedDate || last.publishedDate || null,
    isToAnswer: waitsForAnswer(thread, userId),
    firstLine: firstLineOf(first),
    comments: toCommentViews(comments)
  };
}

function pullRequestUrl({ repository, pullRequestId }, devopsUrl) {
  return `${devopsUrl}/${encodeURIComponent(repository.project.name)}/_git/${encodeURIComponent(repository.name)}/pullrequest/${pullRequestId}`;
}

function toPullRequestView(pullRequest, { devopsUrl, repos, userId, reportParts = {} }) {
  const { repository } = pullRequest;
  const url = pullRequestUrl(pullRequest, devopsUrl);
  return {
    id: pullRequest.pullRequestId,
    url,
    repo: repoNameById(repository.id, repos) || repository.name,
    title: pullRequest.title,
    branch: pullRequest.sourceRefName.replace('refs/heads/', ''),
    isDraft: Boolean(pullRequest.isDraft),
    autoComplete: Boolean(pullRequest.autoCompleteSetBy),
    turn: pullRequestTurn(pullRequest, userId),
    commentsToAnswer: countCommentsToAnswer(pullRequest.threads || [], userId),
    threads: humanThreads(pullRequest).map(thread => toThreadView(thread, url, userId)).sort(byOpenThenNewest),
    // Its part of the newest review report
    report: reportParts[pullRequest.pullRequestId] || null
  };
}

// The PRs that the task links to and that are not among the user's open ones: merged, abandoned, or opened by somebody else.
// One that could not be read is undefined.
function findOtherPullRequests(items, pullRequests, linkedPullRequestById) {
  const ownIds = pullRequests.map(pullRequest => pullRequest.pullRequestId);
  const linkedIds = new Set(items.flatMap(linkedPullRequests).map(link => link.id));
  return [...linkedIds].filter(id => !ownIds.includes(id)).map(id => linkedPullRequestById.get(id));
}

// How far the PRs of a task are, all together, for its tag on the page. Null when it is not known.
function pullRequestStage(pullRequests, otherPullRequests) {
  const open = [...pullRequests, ...otherPullRequests.filter(other => other?.status === 'active')];
  const isAnyMerged = otherPullRequests.some(other => other?.status === 'completed');
  const drafts = open.filter(pullRequest => pullRequest.isDraft).length;
  if (drafts) return drafts < open.length || isAnyMerged ? 'mixed' : 'draft';
  if (open.length) return 'published';
  if (isAnyMerged) return 'merged';
  return otherPullRequests.includes(undefined) ? null : 'none';
}

function toOtherPullRequestView(pullRequest, { devopsUrl, repos }) {
  return {
    id: pullRequest.pullRequestId,
    url: pullRequestUrl(pullRequest, devopsUrl),
    repo: repoNameById(pullRequest.repository.id, repos) || pullRequest.repository.name,
    title: pullRequest.title,
    isDraft: Boolean(pullRequest.isDraft),
    isMerged: pullRequest.status === 'completed'
  };
}

function taskIdsOfPullRequest(pullRequest, items) {
  const linked = items.filter(item => linkedPullRequests(item).some(link => link.id === pullRequest.pullRequestId));
  const found = linked.length ? linked : items.filter(item => containsNumber(pullRequest.sourceRefName, item.id));
  return found.map(item => item.id);
}

// ---------- priorities ----------

// The file is written by a ranking session, so a wrong value must not reach the page
const text = value => (typeof value === 'string' ? value.trim() : '');

function readTogetherTitle(priorities, key) {
  return text(((priorities && priorities.togetherTitles) || {})[key]);
}

const toPriority = value => (value >= 1 && value <= 10 ? Number(value) : null);

function readRanking(priorities, id) {
  const entry = (priorities && priorities.tasks && priorities.tasks[id]) || {};
  return {
    priority: toPriority(entry.priority),
    effort: text(entry.effort),
    title: text(entry.title),
    brief: text(entry.brief),
    reason: text(entry.reason),
    repos: Array.isArray(entry.repos) ? entry.repos : [],
    isSetByHand: entry.isSetByHand === true,
    rankedPriority: toPriority(entry.isSetByHand === true ? entry.rankedPriority : entry.priority)
  };
}

function effortRank(effort) {
  return EFFORT_ORDER.includes(effort) ? EFFORT_ORDER.indexOf(effort) : EFFORT_ORDER.length;
}

const highest = (rankings, name) => rankings.reduce((best, ranking) => ((ranking[name] || 0) > (best[name] || 0) ? ranking : best));

function largestEffort(efforts) {
  return efforts.filter(Boolean).sort((a, b) => effortRank(b) - effortRank(a))[0] || null;
}

function compareTasks(a, b) {
  return (b.priority || 0) - (a.priority || 0) || effortRank(a.effort) - effortRank(b.effort) || a.items[0].id - b.items[0].id;
}

// ---------- tasks ----------

function reposOfTask(items, rankings, pullRequests, { branches, repos, stateGroups }) {
  // The links also contain merged PRs, whose branches are usually deleted already
  const started = [
    ...pullRequests.map(pullRequest => repoNameById(pullRequest.repository.id, repos)),
    ...items.flatMap(linkedPullRequests).map(link => repoNameById(link.repoId, repos)),
    ...items.flatMap(item => reposOfBranches(item.id, branches, repos))
  ];
  const expected = rankings.flatMap(ranking => ranking.repos);
  // A parked branch of a task that has not started shows only a part of the repos it will need
  const isWaitingToStart = !pullRequests.length && groupOfState(items[0].fields['System.State'], stateGroups) === 'notStarted';
  const sources = [
    isWaitingToStart ? [...started, ...expected] : started,
    expected,
    items.flatMap(item => reposFromTitle(item.fields['System.Title'], repos))
  ];
  return sources.map(names => inConfigOrder(names, repos)).find(names => names.length) || [];
}

function hasBranchesButNoPullRequest(items, pullRequests, { branches, repos, stateGroups }) {
  return groupOfState(items[0].fields['System.State'], stateGroups) === 'active'
    && !pullRequests.length
    && !items.some(item => linkedPullRequests(item).length)
    && items.some(item => reposOfBranches(item.id, branches, repos).length);
}

// The user's own label
function toNoteView(taskSettings, key) {
  const settings = settingsOf(taskSettings, key);
  return { note: noteOf(settings), noteColor: noteColorOf(settings) };
}

function toTask(items, pullRequests, context) {
  const { priorities, parentById, devopsUrl, userId, stateGroups, linkedPullRequestById, taskSettings } = context;
  const rankings = items.map(item => readRanking(priorities, item.id));
  // A priority set by hand wins over a higher ranked one. The reason explains the score, so both come from the same item.
  const byHand = rankings.filter(ranking => ranking.isSetByHand);
  const leading = highest(byHand.length ? byHand : rankings, 'priority');
  const key = keyOf(items.map(item => item.id));
  const itemViews = items.map((item, index) => ({
    id: item.id,
    rev: item.rev,
    url: workItemUrl(devopsUrl, item),
    state: item.fields['System.State'],
    devopsTitle: item.fields['System.Title'],
    title: rankings[index].title || titleWithoutMarks(item.fields['System.Title']),
    brief: rankings[index].brief
  }));
  const isJoined = items.length > 1;
  const parent = items.map(item => parentById.get(parentId(item))).find(Boolean);
  const taskRepos = reposOfTask(items, rankings, pullRequests, context);
  const news = findNews(pullRequests, userId);
  // The linked PRs are read only for active tasks
  const isActive = groupOfState(itemViews[0].state, stateGroups) === 'active';
  const otherPullRequests = isActive ? findOtherPullRequests(items, pullRequests, linkedPullRequestById) : [];

  return {
    key,
    state: itemViews[0].state,
    items: itemViews,
    title: (isJoined && readTogetherTitle(priorities, key)) || itemViews[0].title,
    brief: isJoined ? '' : itemViews[0].brief,
    ...toNoteView(taskSettings, key),
    reason: leading.reason,
    priority: leading.priority,
    effort: largestEffort(rankings.map(ranking => ranking.effort)),
    isPrioritySetByHand: leading.isSetByHand,
    rankedPriority: highest(rankings, 'rankedPriority').rankedPriority,
    repos: taskRepos,
    onlyRepo: onlyOne(taskRepos),
    parent: parent ? { id: parent.id, title: parent.fields['System.Title'], url: workItemUrl(devopsUrl, parent) } : null,
    turn: hasBranchesButNoPullRequest(items, pullRequests, context) ? NO_PULL_REQUEST_YET : taskTurn(pullRequests, userId),
    pullRequests: pullRequests.map(pullRequest => toPullRequestView(pullRequest, context)),
    pullRequestStage: isActive ? pullRequestStage(pullRequests, otherPullRequests) : null,
    otherPullRequests: otherPullRequests
      .filter(other => ['active', 'completed'].includes(other?.status))
      .map(other => toOtherPullRequestView(other, context)),
    newsAt: news ? news.at : null,
    newsBy: news ? news.by : null
  };
}

// ---------- finished tasks with files on disk ----------

// The branch tells what a copy is used for now. The folder name may come from an older task.
function taskNumbersOfEntry(entry) {
  const fromBranch = entry.isRepoCopy && entry.branch ? findTaskNumbers(entry.branch) : [];
  return fromBranch.length ? fromBranch : findTaskNumbers(entry.name);
}

function findLeftovers({ diskEntries, openIds, otherItems, userId, finishedStates, devopsUrl, repos, branches, priorities, taskSettings }) {
  const finishedById = new Map(otherItems
    .filter(item => finishedStates.includes(item.fields['System.State'])
      && (item.fields['System.AssignedTo'] || {}).id === userId)
    .map(item => [item.id, item]));

  const entriesById = new Map();
  for (const entry of diskEntries) {
    // Other numbers in a name can be PR numbers or dates, so the first one that is the user's task counts
    const id = taskNumbersOfEntry(entry).find(number => openIds.has(number) || finishedById.has(number));
    if (!id || openIds.has(id)) continue;
    entriesById.set(id, [...(entriesById.get(id) || []), entry]);
  }

  return [...entriesById].sort(([a], [b]) => b - a).map(([id, entries]) => {
    const item = finishedById.get(id);
    const title = item.fields['System.Title'];
    const copies = entries.filter(entry => entry.isRepoCopy);
    const worked = inConfigOrder([
      ...reposOfBranches(id, branches, repos),
      ...copies.filter(copy => copy.branch && containsNumber(copy.branch, id)).map(copy => repoNameByRemoteUrl(copy.remoteUrl, repos))
    ], repos);
    return {
      id,
      url: workItemUrl(devopsUrl, item),
      title: readRanking(priorities, id).title || titleWithoutMarks(title),
      onlyRepo: onlyOne(worked.length ? worked : reposFromTitle(title, repos)),
      ...toNoteView(taskSettings, String(id)),
      repoCopies: copies.length,
      otherFiles: entries.length - copies.length
    };
  });
}

// ---------- which other work items are needed ----------

function idsToLookUp(openItems, diskEntries) {
  const openIds = new Set(openItems.map(item => item.id));
  const ids = [
    ...openItems.flatMap(item => [parentId(item), ...childIds(item)]),
    ...diskEntries.flatMap(taskNumbersOfEntry)
  ];
  return [...new Set(ids)].filter(id => id && !openIds.has(id));
}

// ---------- the whole answer ----------

// `reportParts` are the parts of the review reports by PR id, see readReportParts.
// `linkedPullRequestsOfActive` are the PRs of active tasks that are not in `pullRequests`, see loadLinkedPullRequests.
function buildTaskOverview({
  config, userId, openItems, otherItems, pullRequests, linkedPullRequestsOfActive = [], branches, priorities, taskSettings = {}, diskEntries, reportParts = {}
}) {
  const { finishedStates } = config.devops;
  const { repos, stateGroups } = config;
  const devopsUrl = config.devops.url;
  const openIds = new Set(openItems.map(item => item.id));
  const isOpen = item => !finishedStates.includes(item.fields['System.State']);
  const openOtherIds = new Set(otherItems.filter(isOpen).map(item => item.id));
  const hasOpenChild = item => childIds(item).some(id => openIds.has(id) || openOtherIds.has(id));

  const taskItems = openItems.filter(item => !hasOpenChild(item));
  const parentById = new Map([...openItems, ...otherItems].map(item => [item.id, item]));
  const taskIdsByPullRequest = new Map(pullRequests.map(pullRequest => [pullRequest, taskIdsOfPullRequest(pullRequest, taskItems)]));
  const linkedPullRequestById = new Map(linkedPullRequestsOfActive.map(pullRequest => [pullRequest.pullRequestId, pullRequest]));
  const context = { devopsUrl, userId, repos, stateGroups, branches, priorities, taskSettings, parentById, reportParts, linkedPullRequestById };

  const groups = Object.fromEntries(GROUP_NAMES.map(name => [name, []]));
  for (const items of joinItems(taskItems, priorities && priorities.doneTogether, item => groupOfState(item.fields['System.State'], stateGroups))) {
    const ownPullRequests = pullRequests.filter(pullRequest =>
      items.some(item => taskIdsByPullRequest.get(pullRequest).includes(item.id)));
    groups[groupOfState(items[0].fields['System.State'], stateGroups)].push(toTask(items, ownPullRequests, context));
  }
  GROUP_NAMES.forEach(name => groups[name].sort(compareTasks));

  return {
    openTaskCount: openItems.length,
    // Parked tasks have no priority on purpose
    withoutPriorityCount: [...groups.active, ...groups.notStarted, ...groups.waiting].filter(task => task.priority === null).length,
    groups: {
      ...groups,
      finishedWithFiles: findLeftovers({ diskEntries, openIds, otherItems, userId, finishedStates, devopsUrl, repos, branches, priorities, taskSettings }),
      prsWithoutTask: pullRequests
        .filter(pullRequest => taskIdsByPullRequest.get(pullRequest).length === 0)
        .map(pullRequest => toPullRequestView(pullRequest, context))
    }
  };
}

module.exports = {
  EFFORT_ORDER, buildTaskOverview, idsToLookUp, containsNumber, findTaskNumbers, findPullRequestNumbers, pullRequestTurn, taskTurn,
  linkedPullRequests, repoNameById, repoNameByRemoteUrl, waitsForAnswer
};
