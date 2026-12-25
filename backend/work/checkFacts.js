// Collects up front, in parallel, the facts that a session needs to check all active tasks, as short plain-text lines.
// It only reads: GETs from DevOps, git commands that change nothing, one `git fetch` per repository (which only updates
// what git knows about the server's branches), and the ends of Claude transcripts.
// Texts from DevOps, git and transcripts are data: they are shortened and put on one line, never acted on.
const fs = require('fs');
const { execFile } = require('child_process');
const { runGit } = require('./copyStates');
const { containsNumber, linkedPullRequests, repoNameById, repoNameByRemoteUrl, waitsForAnswer } = require('./taskModel');
const { firstName, shorten, textComments, humanThreads, isResolved, fileOf } = require('./prThreads');
const { readPrompt, textBlocks, isToolResult } = require('./claudeSessions');
const { normalizePath } = require('./folderPaths');

const DEVOPS_AT_ONCE = 8;
const GIT_AT_ONCE = 6;
const FETCHES_AT_ONCE = 8;
const FETCH_TIMEOUT_MS = 30 * 1000;
const TAIL_BYTES = 2 * 1024 * 1024;
const LONGER_TAIL_BYTES = 8 * 1024 * 1024;

const NEWEST_COMMENTS = 3;
const MAX_SESSIONS = 3;
const PROMPTS_SHOWN = 2;
const NAMES_SHOWN = 5;
const BUILD_ERRORS_SHOWN = 3;
const THREAD_COMMENTS_SHOWN = 6;
// More commits than this on no server branch are counted as "at least"
const MAX_LOCAL_COMMITS = 5000;
const LENGTH = {
  title: 200, description: 1200, otherField: 600, comment: 400, pullRequestDescription: 800, threadComment: 300, buildError: 300,
  shortThreadComment: 150, prompt: 500, newestAnswer: 1500, olderAnswer: 600, question: 300, subject: 120
};

const RELATED_FIELDS = ['System.Title', 'System.State', 'System.WorkItemType', 'System.AssignedTo'];
const RELATION_NAMES = { 'System.LinkTypes.Hierarchy-Reverse': 'Parent', 'System.LinkTypes.Hierarchy-Forward': 'Child', 'System.LinkTypes.Related': 'Related' };
const NOT_WORK_ITEM_LINKS = ['ArtifactLink', 'AttachedFile', 'Hyperlink'];
const VOTES = { 10: 'approved', 5: 'approved with suggestions', 0: 'no vote', '-5': 'waiting for author', '-10': 'rejected' };
const THREAD_STATES = { active: 'active', pending: 'pending', fixed: 'fixed', wontFix: "won't fix", closed: 'closed', byDesign: 'by design' };
const MERGE_STATES = {
  conflicts: 'merge conflicts', rejectedByPolicy: 'the merge is rejected by a policy', failure: 'the merge failed', queued: 'the merge check is queued',
  notSet: 'the merge was not checked yet'
};
const POLICY_STATES = { approved: 'approved', rejected: 'rejected', running: 'running', queued: 'queued', broken: 'broken (the policy itself fails)' };
const FETCH_ARGS = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '-q', '--no-recurse-submodules', '--no-write-fetch-head', 'origin'];
const REFS_ARGS = ['for-each-ref', '--format=%(refname)%09%(objectname)', 'refs/heads', 'refs/remotes/origin'];
// One record per commit: id, parents, date and subject
const LOCAL_LOG_ARGS = ['log', '--format=%H%x1f%P%x1f%cI%x1f%s%x1e', `--max-count=${MAX_LOCAL_COMMITS}`];

// ---------- small helpers ----------

const list = value => (Array.isArray(value) ? value : []);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const branchName = ref => String(ref || '').replace(/^refs\/heads\//, '');

function oneLine(text) {
  return String(text || '').split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ');
}

// A long answer keeps its end, because a question to the user is usually there
function clip(text, length, keepEnd = false) {
  if (text.length <= length || !keepEnd) return shorten(text, length);
  const end = Math.floor(length / 3);
  return `${text.slice(0, length - end - 3).trimEnd()} … ${text.slice(-end).trimStart()}`;
}

const quote = (text, length, keepEnd = false) => `"${clip(oneLine(text), length, keepEnd)}"`;

function htmlToText(html) {
  return String(html || '')
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<img\b[^>]*>/gi, ' [image] ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (match, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

const isDate = value => Boolean(value) && !Number.isNaN(Date.parse(value));

// "17 Dec" and "17 Dec 11:29", with the year only when it is not this year
function createDates(timeZone, now) {
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const partsOf = value => Object.fromEntries(format.formatToParts(new Date(value)).map(({ type, value: part }) => [type, part]));
  const thisYear = partsOf(now).year;
  const dayOf = parts => `${parts.day} ${parts.month}${parts.year === thisYear ? '' : ` ${parts.year}`}`;
  return {
    day: value => (isDate(value) ? dayOf(partsOf(value)) : 'an unknown day'),
    time: value => {
      if (!isDate(value)) return 'an unknown time';
      const parts = partsOf(value);
      return `${dayOf(parts)} ${parts.hour}:${parts.minute}`;
    }
  };
}

// Runs at most `size` pieces of work at once
function createLimit(size) {
  let running = 0;
  const waiting = [];
  const startNext = () => {
    while (running < size && waiting.length) {
      const { work, resolve, reject } = waiting.shift();
      running += 1;
      Promise.resolve().then(work).then(resolve, reject).finally(() => {
        running -= 1;
        startNext();
      });
    }
  };
  return work => new Promise((resolve, reject) => {
    waiting.push({ work, resolve, reject });
    startNext();
  });
}

const describeError = error => oneLine((error && error.message) || String(error)).replace(/\.$/, '') || 'unknown error';

// git puts its own message after the first line of the error
function describeGitError(error, timeoutMs) {
  if (error && (error.killed || error.signal)) return `git did not finish ${timeoutMs ? `in ${Math.round(timeoutMs / 1000)} s` : 'in time'}`;
  const lines = String((error && error.message) || error).split('\n').map(line => line.trim()).filter(Boolean);
  const details = lines.slice(1);
  const chosen = details.find(line => /^(fatal|error):/.test(line)) || details[details.length - 1] || lines[0] || 'unknown error';
  return shorten(chosen.replace(/^(fatal|error):\s*/, ''), 200);
}

// ---------- default readers ----------

// Like runGit, but with a longer timeout for a fetch, and with settings of its own. A fetch must never ask for a password: then it fails.
function runLongGit(folder, args, timeoutMs, env = {}) {
  const options = {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', ...env },
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024
  };
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', folder, '-c', 'core.fsmonitor=false', ...args], options, (error, output) => (error ? reject(error) : resolve(output)));
  });
}

const runGitCommand = (folder, args, { timeoutMs, env } = {}) => (timeoutMs ? runLongGit(folder, args, timeoutMs, env) : runGit(folder, args));

// Windows' credential manager takes about 1.5 s for each fetch and answers one fetch at a time. The app's DevOps token works
// for git, too. The settings name the DevOps address, so git sends the token only there, and only this git process sees them.
function tokenSettingsForFetch(devopsConfig) {
  const token = devopsConfig && devopsConfig.tokenEnvironmentVariable && process.env[devopsConfig.tokenEnvironmentVariable];
  if (!token || !devopsConfig.url) return null;
  const url = devopsConfig.url.replace(/\/+$/, '');
  return {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: `credential.${url}.helper`,
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: `http.${url}.extraHeader`,
    GIT_CONFIG_VALUE_1: `Authorization: Basic ${Buffer.from(`:${token}`).toString('base64')}`
  };
}

// The last `maxBytes` of a file. When it does not start at the beginning, its first line is only a part of a line.
async function readFileTail(filePath, maxBytes) {
  const file = await fs.promises.open(filePath, 'r');
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    return { text: buffer.toString('utf8', 0, bytesRead), isWholeFile: start === 0 };
  } finally {
    await file.close();
  }
}

// ---------- work items ----------

function relatedLinks(item) {
  return list(item.relations)
    .filter(relation => !NOT_WORK_ITEM_LINKS.includes(relation.rel))
    .map(relation => {
      const match = /workItems\/(\d+)$/i.exec(relation.url || '');
      return match && { id: Number(match[1]), name: (relation.attributes && relation.attributes.name) || RELATION_NAMES[relation.rel] || relation.rel };
    })
    .filter(Boolean);
}

function describePerson(identity, userId) {
  if (!identity || !identity.displayName) return 'nobody';
  return identity.id === userId ? 'you' : firstName(identity.displayName);
}

function describeRelated(link, related, userId) {
  if (!related) return `  ${link.name}: #${link.id} (cannot be read)`;
  const { fields } = related;
  const assigned = fields['System.AssignedTo'] ? `, assigned to ${describePerson(fields['System.AssignedTo'], userId)}` : ', not assigned';
  return `  ${link.name}: #${link.id} ${fields['System.WorkItemType']}, ${fields['System.State']}${assigned}: ${quote(fields['System.Title'], LENGTH.title)}`;
}

function describeWorkItem(item, { comments, relatedById, relatedProblem }, context) {
  const { fields } = item;
  const { dates, userId } = context;
  const since = fields['Microsoft.VSTS.Common.StateChangeDate'];
  const commentCount = comments.answer ? comments.answer.totalCount : fields['System.CommentCount'] || 0;
  const lines = [
    `Work item #${item.id} ${fields['System.WorkItemType'] || 'item'} ${quote(fields['System.Title'], LENGTH.title)}: ${fields['System.State']}`
      + `${since ? ` since ${dates.day(since)}` : ''}${fields['System.Reason'] ? ` (reason "${fields['System.Reason']}")` : ''}`
      + `, last changed ${dates.day(fields['System.ChangedDate'])}, ${plural(commentCount, 'comment')}`
  ];
  const texts = [
    ['Description', fields['System.Description'], LENGTH.description],
    ['Repro steps', fields['Microsoft.VSTS.TCM.ReproSteps'], LENGTH.description],
    ['Acceptance criteria', fields['Microsoft.VSTS.Common.AcceptanceCriteria'], LENGTH.otherField]
  ];
  for (const [name, html, length] of texts) {
    const text = oneLine(htmlToText(html));
    if (text) lines.push(`  ${name}: ${quote(text, length)}`);
  }
  if (comments.problem) lines.push(context.problem(`  Comments of #${item.id}: ${comments.problem}`));
  // Oldest first, so that they read as a conversation
  const newest = list(comments.answer && comments.answer.comments)
    .sort((a, b) => String(b.createdDate).localeCompare(String(a.createdDate))).slice(0, NEWEST_COMMENTS).reverse();
  for (const comment of newest) {
    lines.push(`  Comment by ${describePerson(comment.createdBy, userId)}, ${dates.time(comment.createdDate)}: ${quote(htmlToText(comment.text), LENGTH.comment)}`);
  }
  if (relatedProblem && relatedLinks(item).length) lines.push(context.problem(`  Related work items of #${item.id}: ${relatedProblem}`));
  else lines.push(...relatedLinks(item).map(link => describeRelated(link, relatedById.get(link.id), userId)));
  return lines;
}

// ---------- pull requests ----------

const describeReviewer = (reviewer, userId) => {
  const name = reviewer.id === userId ? 'you' : reviewer.isContainer ? String(reviewer.displayName).split('\\').pop().trim() : firstName(reviewer.displayName);
  const vote = VOTES[reviewer.vote] || `vote ${reviewer.vote}`;
  return `${name} ${vote}${reviewer.isRequired ? ' (required)' : ''}${reviewer.hasDeclined ? ' (declined)' : ''}`;
};

const stateOfThread = thread => THREAD_STATES[thread.status] || thread.status || 'no state';

// A resolved thread is short: its first and its last comment
function describeThread(thread, context, isShort = false) {
  const { dates, userId } = context;
  const comments = textComments(thread);
  const file = fileOf(thread);
  const parts = [`Thread ${thread.id}`, stateOfThread(thread)];
  if (file) parts.push(`${file.fullPath.replace(/^\//, '')}${file.line ? `:${file.line}` : ''}`);
  if (waitsForAnswer(thread, userId)) parts.push('waits for your answer');
  const describeComment = (comment, length) => (
    `${describePerson(comment.author, userId).replace(/^you$/, 'You')} ${dates.day(comment.publishedDate)}: ${quote(comment.content, length)}`);
  if (isShort) {
    const ends = comments.length > 1 ? [comments[0], comments[comments.length - 1]] : comments;
    const between = comments.length > 2 ? ` (${plural(comments.length - 2, 'comment')} between)` : '';
    return `  ${parts.join(', ')}: ${ends.map(comment => describeComment(comment, LENGTH.shortThreadComment)).join(` /${between} `)}`;
  }
  const shown = comments.length > THREAD_COMMENTS_SHOWN ? [...comments.slice(0, 2), null, ...comments.slice(-3)] : comments;
  const texts = shown.map(comment => (comment ? describeComment(comment, LENGTH.threadComment) : `(${comments.length - 5} more comments)`));
  return `  ${parts.join(', ')}: ${texts.join(' / ')}`;
}

// In a merged or abandoned PR, resolved threads are only counted
function describeResolvedThreads(threads) {
  const counts = new Map();
  threads.forEach(thread => counts.set(stateOfThread(thread), (counts.get(stateOfThread(thread)) || 0) + 1));
  return `  ${plural(threads.length, 'resolved thread')}: ${[...counts].map(([state, count]) => `${count} ${state}`).join(', ')}`;
}

const lastCommentAt = thread => textComments(thread).map(comment => comment.lastUpdatedDate || comment.publishedDate || '').sort().pop() || '';
// A thread without a state is a plain comment, so it is shown whole like an open one
const isOpenThread = thread => !isResolved(thread);
const byOpenThenNewest = (a, b) => Number(isOpenThread(b)) - Number(isOpenThread(a)) || lastCommentAt(b).localeCompare(lastCommentAt(a));

function describePullRequestHead(pullRequest, context) {
  const { dates, config } = context;
  const repo = repoNameById(pullRequest.repository.id, config.repos) || pullRequest.repository.name;
  const parts = [];
  if (pullRequest.status === 'completed') parts.push(`merged on ${dates.time(pullRequest.closedDate)}`);
  else if (pullRequest.status === 'abandoned') parts.push(`abandoned on ${dates.time(pullRequest.closedDate)}`);
  else {
    parts.push(pullRequest.isDraft ? 'open, draft' : 'open');
    if (pullRequest.mergeStatus && pullRequest.mergeStatus !== 'succeeded') parts.push(MERGE_STATES[pullRequest.mergeStatus] || `merge status ${pullRequest.mergeStatus}`);
    parts.push(pullRequest.autoCompleteSetBy ? 'auto-complete on' : 'auto-complete off');
  }
  parts.push(`${branchName(pullRequest.sourceRefName)} → ${branchName(pullRequest.targetRefName)}`, `created ${dates.day(pullRequest.creationDate)}`);
  return `PR ${pullRequest.pullRequestId} in ${repo} ${quote(pullRequest.title, LENGTH.title)}: ${parts.join(', ')}`;
}

// A build policy names its pipeline only sometimes. The page's newest PR builds know the names of the pipelines.
function describePolicyHead(evaluation, buildNames) {
  const { configuration = {}, context = {} } = evaluation;
  const type = (configuration.type && configuration.type.displayName) || 'Policy';
  const settings = configuration.settings || {};
  const pipeline = settings.displayName || context.buildDefinitionName || buildNames.get(settings.buildDefinitionId) || `pipeline ${settings.buildDefinitionId}`;
  const name = type === 'Build' ? `Build "${pipeline}"` : `Policy "${type}"`;
  const parts = [POLICY_STATES[evaluation.status] || evaluation.status];
  if (context.buildId) parts.push(`build ${context.buildId}`);
  if (context.isExpired) parts.push('result out of date, it must run again');
  return `  ${name}${configuration.isBlocking ? ' (blocking)' : ' (optional)'}: ${parts.join(', ')}`;
}

// The errors of the steps, the real ones first: the job and the build only repeat that a step failed
function findBuildErrors(records) {
  const ordered = [...records].sort((a, b) => Number(b.type === 'Task') - Number(a.type === 'Task') || (a.order || 0) - (b.order || 0));
  const errors = ordered.flatMap(record => list(record.issues)
    .filter(issue => issue.type === 'error' && issue.message)
    .map(issue => `${record.name ? `${record.name}: ` : ''}${oneLine(issue.message)}`));
  return [...new Set(errors)].slice(0, BUILD_ERRORS_SHOWN);
}

async function describePolicies(pullRequest, context) {
  const { devops, ask } = context;
  const { project } = pullRequest.repository;
  let evaluations;
  try {
    evaluations = await ask(() => devops.getPolicyEvaluations(project.name, project.id, pullRequest.pullRequestId));
  } catch (error) {
    return [context.problem(`  Builds and policies of PR ${pullRequest.pullRequestId}: ${describeError(error)}`)];
  }
  const shown = list(evaluations).filter(evaluation => evaluation.status !== 'notApplicable');
  if (!shown.length) return ['  Builds and policies: none'];
  return Promise.all(shown.map(async evaluation => {
    const head = describePolicyHead(evaluation, context.buildNames);
    const buildId = evaluation.context && evaluation.context.buildId;
    const isBuild = evaluation.configuration && evaluation.configuration.type && evaluation.configuration.type.displayName === 'Build';
    if (!isBuild || evaluation.status !== 'rejected' || !buildId) return head;
    try {
      const errors = findBuildErrors(await ask(() => devops.getBuildTimeline(project.name, buildId)));
      return `${head}; ${errors.length ? `errors: ${errors.map(error => quote(error, LENGTH.buildError)).join(' / ')}` : 'the build log names no error'}`;
    } catch (error) {
      return context.problem(`${head}; its errors cannot be read: ${describeError(error)}`);
    }
  }));
}

async function describePullRequest({ pullRequest, threads }, context) {
  const lines = [describePullRequestHead(pullRequest, context)];
  const reviewers = list(pullRequest.reviewers).filter(reviewer => !(reviewer.isContainer && !reviewer.vote));
  lines.push(`  Reviewers: ${reviewers.length ? reviewers.map(reviewer => describeReviewer(reviewer, context.userId)).join(', ') : 'none'}`);
  if (oneLine(pullRequest.description)) lines.push(`  Description: ${quote(pullRequest.description, LENGTH.pullRequestDescription)}`);
  if (threads.problem) lines.push(context.problem(`  Comment threads of PR ${pullRequest.pullRequestId}: ${threads.problem}`));
  else {
    const human = humanThreads({ threads: threads.list }).sort(byOpenThenNewest);
    const resolved = human.filter(thread => !isOpenThread(thread));
    lines.push(...human.filter(isOpenThread).map(thread => describeThread(thread, context)));
    if (pullRequest.status === 'active') lines.push(...resolved.map(thread => describeThread(thread, context, true)));
    else if (resolved.length) lines.push(describeResolvedThreads(resolved));
    if (!human.length) lines.push('  No comment threads written by people');
  }
  if (pullRequest.status === 'active') lines.push(...await describePolicies(pullRequest, context));
  return lines;
}

// The open PRs come with the sources. The merged and abandoned ones that the work items link to are read here, once each.
function createPullRequestSource(sources, context) {
  const { devops, ask } = context;
  const openById = new Map(sources.pullRequests.map(pullRequest => [pullRequest.pullRequestId, pullRequest]));
  const linkedByOpenItems = new Set(sources.openItems.flatMap(linkedPullRequests).map(link => link.id));
  const loaded = new Map();

  function load({ id, repoId }) {
    if (!loaded.has(id)) {
      loaded.set(id, (async () => {
        const [pullRequest, threads] = await Promise.all([
          ask(() => devops.getPullRequest(id)),
          ask(() => devops.getThreads(repoId, id)).then(value => ({ list: value }), error => ({ problem: describeError(error) }))
        ]);
        return { pullRequest, threads };
      })().catch(error => ({ id, problem: describeError(error) })));
    }
    return loaded.get(id);
  }

  // `items` are the task's work items
  return async function pullRequestsOf(task, items) {
    const links = items.flatMap(linkedPullRequests);
    const linkedIds = new Set(links.map(link => link.id));
    const open = sources.pullRequests.filter(pullRequest => linkedIds.has(pullRequest.pullRequestId)
      || (!linkedByOpenItems.has(pullRequest.pullRequestId) && task.itemIds.some(id => containsNumber(pullRequest.sourceRefName, id))));
    const others = links.filter((link, index) => !openById.has(link.id) && links.findIndex(other => other.id === link.id) === index);
    const found = [
      ...open.map(pullRequest => ({ pullRequest, threads: { list: list(pullRequest.threads) } })),
      ...await Promise.all(others.map(load))
    ];
    // Open ones first, then the newest
    const rank = entry => (entry.pullRequest ? (entry.pullRequest.status === 'active' ? 2 : 1) : 0);
    return found.sort((a, b) => rank(b) - rank(a)
      || String((b.pullRequest || {}).closedDate || '').localeCompare(String((a.pullRequest || {}).closedDate || '')));
  };
}

// What git needs to know of a PR
function toBranchFacts({ pullRequest }, config) {
  return pullRequest && {
    id: pullRequest.pullRequestId,
    repo: repoNameById(pullRequest.repository.id, config.repos) || pullRequest.repository.name,
    source: branchName(pullRequest.sourceRefName),
    target: branchName(pullRequest.targetRefName),
    isOpen: pullRequest.status === 'active'
  };
}

// ---------- DevOps facts of the tasks ----------

function createWorkItemSource(sources, tasks, context) {
  const { devops, ask } = context;
  const openById = new Map(sources.openItems.map(item => [item.id, item]));
  const missingIds = [...new Set(tasks.flatMap(task => task.itemIds))].filter(id => !openById.has(id));
  // A task's items are open ones, so they are read again only when they were not loaded with the page
  const itemsPromise = (missingIds.length ? ask(() => devops.getWorkItemsWithRelations(missingIds)) : Promise.resolve([])).then(
    loaded => ({ byId: new Map([...openById, ...loaded.map(item => [item.id, item])]) }),
    error => ({ byId: openById, problem: describeError(error) })
  );

  // One call for the related work items of all tasks
  const relatedPromise = itemsPromise.then(async ({ byId }) => {
    const ids = [...new Set(tasks.flatMap(task => task.itemIds).map(id => byId.get(id)).filter(Boolean).flatMap(relatedLinks).map(link => link.id))];
    if (!ids.length) return { byId: new Map() };
    try {
      return { byId: new Map((await ask(() => devops.getWorkItemFields(ids, RELATED_FIELDS))).map(item => [item.id, item])) };
    } catch (error) {
      return { byId: new Map(), problem: describeError(error) };
    }
  });

  return {
    async itemsOf(task) {
      const { byId, problem } = await itemsPromise;
      return { items: task.itemIds.map(id => byId.get(id)).filter(Boolean), missing: task.itemIds.filter(id => !byId.has(id)), problem };
    },
    related: relatedPromise
  };
}

async function readComments(item, context) {
  if (item.fields['System.CommentCount'] === 0) return {};
  try {
    return { answer: await context.ask(() => context.devops.getWorkItemComments(item.fields['System.TeamProject'], item.id, NEWEST_COMMENTS)) };
  } catch (error) {
    return { problem: describeError(error) };
  }
}

async function gatherDevopsLines(task, { workItems, pullRequestsOf }, context) {
  const { items, missing, problem } = await workItems.itemsOf(task);
  const lines = missing.map(id => context.problem(`Work item #${id}: cannot be read${problem ? `: ${problem}` : ''}`));
  const [itemLines, pullRequests] = await Promise.all([
    Promise.all(items.map(async item => {
      const [comments, related] = await Promise.all([readComments(item, context), workItems.related]);
      return describeWorkItem(item, { comments, relatedById: related.byId, relatedProblem: related.problem }, context);
    })),
    pullRequestsOf(task, items)
  ]);
  lines.push(...itemLines.flat());
  const pullRequestLines = await Promise.all(pullRequests.map(entry => (entry.pullRequest
    ? describePullRequest(entry, context)
    : [context.problem(`PR ${entry.id}: ${entry.problem}`)])));
  lines.push(...(pullRequests.length ? pullRequestLines.flat() : ['No PR is linked to the work items, and no open PR of yours has a branch with their numbers']));
  return { lines, branchFacts: pullRequests.map(entry => toBranchFacts(entry, context.config)).filter(Boolean) };
}

// ---------- git: what it answers ----------

function parseWorktrees(output) {
  return String(output).split(/\r?\n\s*\r?\n/).map(block => {
    const lines = block.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const valueOf = name => {
      const line = lines.find(candidate => candidate === name || candidate.startsWith(`${name} `));
      return line === undefined ? null : line.slice(name.length + 1);
    };
    return {
      path: valueOf('worktree'),
      head: valueOf('HEAD'),
      branch: branchName(valueOf('branch')) || null,
      isBare: valueOf('bare') !== null,
      isPrunable: valueOf('prunable') !== null
    };
  }).filter(worktree => worktree.path);
}

function parseRefs(output) {
  const local = new Map();
  const remote = new Map();
  for (const line of String(output).split(/\r?\n/)) {
    const [name, sha] = line.trim().split('\t');
    if (!name || !sha) continue;
    if (name.startsWith('refs/heads/')) local.set(name.slice('refs/heads/'.length), sha);
    else if (name.startsWith('refs/remotes/origin/') && name !== 'refs/remotes/origin/HEAD') remote.set(name.slice('refs/remotes/origin/'.length), sha);
  }
  return { local, remote };
}

function parseCommits(output) {
  return new Map(String(output).split('\x1e').map(record => record.trim()).filter(Boolean).map(record => {
    const [sha, parents, at, subject] = record.split('\x1f');
    return [sha, { sha, parents: parents ? parents.split(' ') : [], at, subject: subject || '' }];
  }));
}

// `commits` are those on no server branch of the whole repository. Their parents that are not in it are on the server.
function commitsOnlyFrom(tip, commits) {
  const found = [];
  const seen = new Set();
  const stack = [tip];
  while (stack.length) {
    const sha = stack.pop();
    if (seen.has(sha) || !commits.has(sha)) continue;
    seen.add(sha);
    found.push(commits.get(sha));
    stack.push(...commits.get(sha).parents);
  }
  return found.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

// --porcelain=v2 -z: "1 XY sub mH mI mW hH hI path", "u XY sub m1 m2 m3 mW h1 h2 h3 path", "? path"
function parseStatus(output) {
  const entries = String(output).split('\0').filter(Boolean);
  const head = (entries.find(entry => entry.startsWith('# branch.head ')) || '').slice('# branch.head '.length);
  const changed = [];
  const untracked = [];
  for (const entry of entries) {
    if (entry.startsWith('? ')) untracked.push(entry.slice(2));
    else if (entry.startsWith('1 ')) changed.push(entry.split(' ').slice(8).join(' '));
    else if (entry.startsWith('u ')) changed.push(entry.split(' ').slice(10).join(' '));
  }
  return { branch: head && head !== '(detached)' ? head : null, changed, untracked };
}

const parseCounts = output => String(output).trim().split(/\s+/).map(Number);

function parseCherry(output) {
  return String(output).split(/\r?\n/).map(line => line.trim().match(/^([+-])\s+([0-9a-f]+)/)).filter(Boolean)
    .map(([, sign, sha]) => ({ sha, isAlreadyThere: sign === '-' }));
}

// ---------- git: the repositories ----------

// Worktrees share one repository. `git worktree list` names all copies of one, so each repository is fetched once.
async function discoverRepositories(candidates, git) {
  const groups = new Map();
  for (const candidate of candidates) groups.set(candidate.groupKey, [...(groups.get(candidate.groupKey) || []), candidate]);
  const found = [];
  const unreadable = new Map();
  await Promise.all([...groups.values()].map(async group => {
    let rest = group;
    while (rest.length) {
      const [first] = rest;
      try {
        const worktrees = parseWorktrees(await git(first.path, ['worktree', 'list', '--porcelain']));
        const paths = new Set([normalizePath(first.path), ...worktrees.map(worktree => normalizePath(worktree.path))]);
        found.push({ key: normalizePath(worktrees.length ? worktrees[0].path : first.path), runIn: first.path, repoName: first.repoName, worktrees });
        rest = rest.filter(candidate => !paths.has(normalizePath(candidate.path)));
      } catch (error) {
        unreadable.set(normalizePath(first.path), describeGitError(error));
        rest = rest.slice(1);
      }
    }
  }));
  const byKey = new Map();
  for (const repository of found) {
    if (!byKey.has(repository.key)) byKey.set(repository.key, repository);
  }
  return { repositories: [...byKey.values()], unreadable };
}

const usableWorktrees = repository => repository.worktrees.filter(worktree => !worktree.isBare && !worktree.isPrunable);

function findRepository(repositories, folder) {
  const wanted = normalizePath(folder);
  return repositories.find(repository => repository.worktrees.some(worktree => normalizePath(worktree.path) === wanted)
    || normalizePath(repository.runIn) === wanted) || null;
}

// ---------- git: lines ----------

const describeCommit = (commit, dates) => `${quote(commit.subject, LENGTH.subject)} (${dates.day(commit.at)})`;

// `cherry` tells which of the commits are already in another branch with the same change under another id
function describeCherry(cherry, count) {
  if (!cherry) return '';
  if (cherry.problem) return `; the check against ${cherry.ref} failed: ${cherry.problem}`;
  const already = cherry.result.filter(({ isAlreadyThere }) => isAlreadyThere).length;
  if (already === count) return count === 1 ? `; it is already in ${cherry.ref} under another id` : `; all ${count} are already in ${cherry.ref} under other ids`;
  if (!already) return count === 1 ? `; it is not in ${cherry.ref}` : `; none of them is in ${cherry.ref}`;
  return `; ${already} already in ${cherry.ref} under ${already === 1 ? 'another id' : 'other ids'}, ${count - already} not in it`;
}

const isMerge = commit => commit.parents.length > 1;

// Merge commits are counted apart: git cherry does not compare them
function describeLocalCommits({ own, isTruncated }, cherry, dates) {
  const work = own.filter(commit => !isMerge(commit));
  const merges = own.length - work.length;
  const counts = [work.length ? plural(work.length, 'commit') : null, merges ? plural(merges, 'merge commit') : null].filter(Boolean).join(' and ');
  const shown = work.length ? work : own;
  const named = shown.slice(0, NAMES_SHOWN).map(commit => describeCommit(commit, dates)).join(', ');
  const more = shown.length > NAMES_SHOWN ? `, and ${shown.length - NAMES_SHOWN} more` : '';
  return `${isTruncated ? 'at least ' : ''}${counts} on no server branch: ${named}${more}${work.length ? describeCherry(cherry, work.length) : ''}`;
}

// From the commits of the whole repository, or from the copy itself when git did not name its commit
async function readOwnCommits(folder, ref, tip, prepared, git) {
  if (tip && !prepared.commitsProblem) return { own: commitsOnlyFrom(tip, prepared.commits), isTruncated: prepared.isTruncated };
  try {
    const commits = parseCommits(await git(folder, [...LOCAL_LOG_ARGS, ref, '--not', '--remotes']));
    return { own: [...commits.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), isTruncated: commits.size >= MAX_LOCAL_COMMITS };
  } catch (error) {
    return { problem: describeGitError(error) };
  }
}

// The branch that the copy's work goes to: the one of its PR, else the usual one of the repo
function chooseTarget(branch, repoName, branchFacts, refs, config) {
  const inRepo = branchFacts.filter(pullRequest => pullRequest.repo === repoName);
  const own = inRepo.find(pullRequest => pullRequest.source === branch);
  const configured = (list(config.repos).find(repo => repo.name === repoName) || {}).target;
  const candidates = [own && own.target, ...inRepo.map(pullRequest => pullRequest.target), configured, 'dev', 'main', 'master'].filter(Boolean);
  return candidates.find(name => refs.remote.has(name)) || null;
}

// Commits that are in no PR may already be in the PR branch under other ids, for example after a rebase
function chooseCherryBase(branch, repoName, branchFacts, refs, target) {
  const inRepo = branchFacts.filter(pullRequest => pullRequest.repo === repoName);
  const ordered = [...inRepo.filter(pullRequest => pullRequest.source === branch), ...inRepo.filter(pullRequest => pullRequest.isOpen), ...inRepo];
  const withBranch = ordered.find(pullRequest => refs.remote.has(pullRequest.source));
  if (withBranch) return `origin/${withBranch.source}`;
  return target ? `origin/${target}` : null;
}

async function checkCherry(folder, base, tip, commits, git) {
  const own = new Set(commits.filter(commit => !isMerge(commit)).map(commit => commit.sha));
  if (!base || !own.size) return null;
  try {
    return { ref: base, result: parseCherry(await git(folder, ['cherry', base, tip])).filter(({ sha }) => own.has(sha)) };
  } catch (error) {
    return { ref: base, problem: describeGitError(error) };
  }
}

function describeFiles({ changed, untracked }) {
  if (!changed.length && !untracked.length) return 'nothing uncommitted';
  const counts = [changed.length ? plural(changed.length, 'changed file') : null, untracked.length ? plural(untracked.length, 'file not in git', 'files not in git') : null]
    .filter(Boolean).join(' and ');
  const names = [...changed, ...untracked];
  return `${counts} (${names.slice(0, NAMES_SHOWN).join(', ')}${names.length > NAMES_SHOWN ? ', …' : ''})`;
}

function describeServerBranch(branch, counts) {
  if (!branch) return 'detached HEAD, on no branch';
  if (!counts) return `origin/${branch} does not exist`;
  if (counts.problem) return `the comparison with origin/${branch} failed: ${counts.problem}`;
  const [behind, ahead] = counts.value;
  if (!behind && !ahead) return `same as origin/${branch}`;
  return [ahead ? `${plural(ahead, 'commit')} not pushed to origin/${branch}` : null, behind ? `${plural(behind, 'commit')} of origin/${branch} not here` : null]
    .filter(Boolean).join(', ');
}

function describeTarget(subject, target, counts) {
  if (!target) return 'no origin/dev, origin/main or target branch to compare with';
  if (counts.problem) return `the comparison with origin/${target} failed: ${counts.problem}`;
  const [newer, own] = counts.value;
  const further = newer ? ` (origin/${target} has ${plural(newer, 'newer commit')})` : '';
  return own ? `${subject} has ${plural(own, 'commit')} not in origin/${target}${further}` : `${subject} is fully in origin/${target}${further}`;
}

// One git call per target branch compares all branches of the tasks' copies in a repository with it.
// Returns compare(target, ref) => { value: [commits only in the target, commits only in the ref] }, or null when it cannot.
function createTargetComparison(folder, branches, refs, git) {
  const names = branches.flatMap(branch => [
    refs.remote.has(branch) ? `refs/remotes/origin/${branch}` : null,
    refs.local.has(branch) ? `refs/heads/${branch}` : null
  ]).filter(Boolean);
  const byTarget = new Map();
  return (target, ref) => {
    if (!names.includes(ref)) return Promise.resolve(null);
    if (!byTarget.has(target)) {
      byTarget.set(target, git(folder, ['for-each-ref', `--format=%(refname)%09%(ahead-behind:origin/${target})`, ...names])
        .then(output => new Map(String(output).split(/\r?\n/).map(line => line.trim().split('\t')).filter(([name, counts]) => name && counts)
          .map(([name, counts]) => [name, parseCounts(counts)])), () => new Map()));
    }
    return byTarget.get(target).then(counts => (counts.has(ref) ? { value: [counts.get(ref)[1], counts.get(ref)[0]] } : null));
  };
}

async function countBetween(folder, range, git) {
  try {
    return { value: parseCounts(await git(folder, ['rev-list', '--left-right', '--count', range])) };
  } catch (error) {
    return { problem: describeGitError(error) };
  }
}

async function describeCopy(place, prepared, branchFacts, context) {
  const { git, config, dates, problem } = context;
  const label = `Copy ${place.path} (${place.repo || 'unknown repo'}${place.branch ? `, branch ${place.branch}` : ''}${place.isFoundByGit ? ', found by git' : ''})`;
  const status = await place.status;
  if (status.problem) return [problem(`${label}: git cannot read it: ${status.problem}`)];
  const files = describeFiles(status);
  const facts = await prepared;
  if (facts.refsProblem) return [problem(`${label}: ${files}; git cannot read its branches: ${facts.refsProblem}`)];
  const { refs } = facts;
  const { branch } = status;
  const hasServerBranch = Boolean(branch) && refs.remote.has(branch);
  const target = chooseTarget(branch, place.repo, branchFacts, refs, config);
  // The common case needs no git call: the copy is at the commit of its branch on the server
  const isAtServerCommit = hasServerBranch && Boolean(place.head) && place.head === refs.remote.get(branch) && branch === place.branch;
  const measured = hasServerBranch ? `refs/remotes/origin/${branch}` : branch && branch === place.branch && refs.local.has(branch) ? `refs/heads/${branch}` : null;
  const compareWithTarget = async () => (measured && facts.compare && await facts.compare(target, measured))
    || countBetween(place.path, `origin/${target}...${hasServerBranch ? `origin/${branch}` : 'HEAD'}`, git);
  const [serverCounts, targetCounts, ownCommits] = await Promise.all([
    hasServerBranch ? (isAtServerCommit ? { value: [0, 0] } : countBetween(place.path, `origin/${branch}...HEAD`, git)) : null,
    target ? compareWithTarget() : null,
    readOwnCommits(place.path, 'HEAD', place.head, facts, git)
  ]);
  const subject = hasServerBranch ? `origin/${branch}` : branch ? 'the local branch' : 'HEAD';
  const parts = [files, describeServerBranch(branch, serverCounts), describeTarget(subject, target, targetCounts)];
  // Without a branch of its own on the server, its commits can still be on another one, for example the PR branch
  if (!hasServerBranch && ownCommits.own && !ownCommits.own.length) parts.push('all its commits are on server branches');
  const head = `${label}: ${parts.join('; ')}`;
  const lines = [[serverCounts, targetCounts].some(counts => counts && counts.problem) ? problem(head) : head];
  if (ownCommits.problem) lines.push(problem(`  Commits on no server branch of ${place.path}: ${ownCommits.problem}`));
  else if (ownCommits.own.length) {
    const cherry = await checkCherry(place.path, chooseCherryBase(branch, place.repo, branchFacts, refs, target), 'HEAD', ownCommits.own, git);
    const line = `  ${describeLocalCommits(ownCommits, cherry, dates)}`;
    lines.push(cherry && cherry.problem ? problem(line) : line);
  }
  return lines;
}

async function describeLocalBranch(name, repository, prepared, branchFacts, context) {
  const { git, config, dates, problem } = context;
  const facts = await prepared;
  const { refs } = facts;
  const label = `Local branch ${name} in ${repository.repoName || 'a repo'} (${repository.worktrees.length ? repository.worktrees[0].path : repository.runIn}), not checked out`;
  const server = refs.remote.has(name) ? `origin/${name} exists` : `origin/${name} does not exist`;
  const ownCommits = await readOwnCommits(repository.runIn, name, refs.local.get(name), facts, git);
  if (ownCommits.problem) return problem(`${label}: ${server}; commits on no server branch: ${ownCommits.problem}`);
  if (!ownCommits.own.length) return `${label}: ${server}; all its commits are on server branches`;
  const target = chooseTarget(name, repository.repoName, branchFacts, refs, config);
  const cherry = await checkCherry(repository.runIn, chooseCherryBase(name, repository.repoName, branchFacts, refs, target), name, ownCommits.own, git);
  const line = `${label}: ${server}; ${describeLocalCommits(ownCommits, cherry, dates)}`;
  return cherry && cherry.problem ? problem(line) : line;
}

// ---------- git: everything ----------

function namesTask(branch, ids) {
  return Boolean(branch) && ids.some(id => containsNumber(branch, id));
}

function gatherGitFacts({ tasks, sources, git, context, branchFactsOf, timings, startedAt, now }) {
  const repos = list(sources.config.repos);
  const fetchLimit = createLimit(FETCHES_AT_ONCE);
  const diskByPath = new Map(list(sources.disk && sources.disk.copies).map(copy => [normalizePath(copy.path), copy]));
  const openIds = sources.openItems.map(item => item.id);
  const taskIds = [...new Set(tasks.flatMap(task => task.itemIds))];
  const givenCopies = tasks.flatMap(task => list(task.copies));
  const taskBranchesOf = refs => [...refs.local.keys()].filter(name => namesTask(name, taskIds));

  const unreadable = new Map();
  const statusByPath = new Map();
  const statusOf = folder => {
    const key = normalizePath(folder);
    if (!statusByPath.has(key)) {
      statusByPath.set(key, unreadable.has(key)
        ? Promise.resolve({ problem: unreadable.get(key) })
        : git(folder, ['status', '--porcelain=v2', '--branch', '-z', '--no-renames', '--untracked-files=all'])
          .then(parseStatus, error => ({ problem: describeGitError(error) })));
    }
    return statusByPath.get(key);
  };

  // When the token does not work for git, the fetch is tried again the usual way. A fetch that timed out is not.
  const tokenSettings = tokenSettingsForFetch(sources.config.devops);
  const fetchRepository = repository => {
    const run = env => git(repository.runIn, FETCH_ARGS, { timeoutMs: FETCH_TIMEOUT_MS, ...(env ? { env } : {}) });
    return tokenSettings ? run(tokenSettings).catch(error => (error && (error.killed || error.signal) ? Promise.reject(error) : run(null))) : run(null);
  };
  const fetches = new Map();
  const fetchOnce = repository => {
    if (!fetches.has(repository)) {
      fetches.set(repository, fetchLimit(() => fetchRepository(repository)).then(
        () => { repository.isFetched = true; },
        error => { repository.fetchProblem = describeGitError(error, FETCH_TIMEOUT_MS); }
      ).finally(() => { timings.fetchMs = Math.max(timings.fetchMs || 0, now() - startedAt); }));
    }
    return fetches.get(repository);
  };

  // The repositories of the tasks' copies are found first, so that their fetches and statuses start at once
  const taskRepositoriesPromise = discoverRepositories(givenCopies.map(copy => {
    const onDisk = diskByPath.get(normalizePath(copy.path));
    return { path: copy.path, repoName: copy.repo, groupKey: normalizePath(onDisk && onDisk.mainClonePath ? onDisk.mainClonePath : copy.path) };
  }), git).then(found => {
    found.unreadable.forEach((reason, key) => unreadable.set(key, reason));
    givenCopies.forEach(copy => statusOf(copy.path));
    found.repositories.forEach(fetchOnce);
    return found.repositories;
  });

  // Then the other repositories of the configured repos: for local branches of the tasks and for forgotten work
  const repositoriesPromise = taskRepositoriesPromise.then(async taskRepositories => {
    const covered = new Set(taskRepositories.flatMap(repository => [repository.runIn, ...repository.worktrees.map(worktree => worktree.path)]).map(normalizePath));
    const others = [...diskByPath.values()]
      .filter(copy => repoNameByRemoteUrl(copy.remoteUrl, repos) && !covered.has(normalizePath(copy.path)))
      .map(copy => ({ path: copy.path, repoName: repoNameByRemoteUrl(copy.remoteUrl, repos), groupKey: normalizePath(copy.mainClonePath || copy.path) }));
    const keys = new Set(taskRepositories.map(repository => repository.key));
    const { repositories } = await discoverRepositories(others, git);
    return [...taskRepositories, ...repositories.filter(repository => !keys.has(repository.key))];
  });

  // The copies of each task: those it was given, and worktrees whose branch names one of its numbers
  const placesPromise = repositoriesPromise.then(repositories => new Map(tasks.map(task => {
    const given = list(task.copies).map(copy => {
      const repository = findRepository(repositories, copy.path);
      const worktree = repository && repository.worktrees.find(candidate => normalizePath(candidate.path) === normalizePath(copy.path));
      return { ...copy, repository, head: worktree ? worktree.head : null };
    });
    const givenPaths = new Set(given.map(copy => normalizePath(copy.path)));
    const foundByGit = repositories.flatMap(repository => usableWorktrees(repository)
      .filter(worktree => namesTask(worktree.branch, task.itemIds) && !givenPaths.has(normalizePath(worktree.path)))
      .map(worktree => ({ path: worktree.path, repo: repository.repoName, branch: worktree.branch, repository, head: worktree.head, isFoundByGit: true })));
    return [task.key, [...given, ...foundByGit].map(place => ({ ...place, status: statusOf(place.path) }))];
  })));

  // A repository with a task's copy or branch is fetched first. Then its branches and the commits that are on no server branch.
  // `branches` are those of the tasks' copies in it
  async function prepare(repository, hasTaskCopy, branches) {
    const readRefs = async () => parseRefs(await git(repository.runIn, REFS_ARGS));
    let refs;
    if (hasTaskCopy || fetches.has(repository)) {
      await fetchOnce(repository);
      refs = await readRefs();
    } else {
      refs = await readRefs();
      if (taskBranchesOf(refs).length) {
        await fetchOnce(repository);
        if (repository.isFetched) refs = await readRefs();
      }
    }
    const compare = createTargetComparison(repository.runIn, branches, refs, git);
    const tips = [...new Set([...usableWorktrees(repository).map(worktree => worktree.head), ...taskBranchesOf(refs).map(name => refs.local.get(name))].filter(Boolean))];
    if (!tips.length) return { refs, compare, commits: new Map(), isTruncated: false };
    try {
      const commits = parseCommits(await git(repository.runIn, [...LOCAL_LOG_ARGS, ...tips, '--not', '--remotes']));
      return { refs, compare, commits, isTruncated: commits.size >= MAX_LOCAL_COMMITS };
    } catch (error) {
      return { refs, compare, commits: new Map(), commitsProblem: describeGitError(error) };
    }
  }

  const preparedPromise = Promise.all([repositoriesPromise, placesPromise]).then(([repositories, placesByTask]) => {
    const places = [...placesByTask.values()].flat();
    const branchesIn = repository => [...new Set(places.filter(place => place.repository === repository && place.branch).map(place => place.branch))];
    return new Map(repositories.map(repository => [repository, prepare(repository, places.some(place => place.repository === repository), branchesIn(repository)).catch(error => {
      const reason = describeGitError(error);
      return { refs: { local: new Map(), remote: new Map() }, commits: new Map(), commitsProblem: reason, refsProblem: reason };
    })]));
  });

  // Local branches that name the task and are checked out nowhere
  async function describeBranchesOfTask(task, repository, prepared, branchFacts) {
    const { refs, refsProblem } = await prepared;
    if (refsProblem) return [];
    const checkedOut = new Set(usableWorktrees(repository).map(worktree => worktree.branch).filter(Boolean));
    const names = [...refs.local.keys()].filter(name => namesTask(name, task.itemIds) && !checkedOut.has(name));
    return Promise.all(names.map(name => describeLocalBranch(name, repository, prepared, branchFacts, context)));
  }

  async function linesOfTask(task) {
    const [placesByTask, preparedByRepository] = await Promise.all([placesPromise, preparedPromise]);
    const branchFacts = await branchFactsOf(task);
    const places = placesByTask.get(task.key);
    const copyLines = await Promise.all(places.map(place => (place.repository
      ? describeCopy(place, preparedByRepository.get(place.repository), branchFacts, context)
      : place.status.then(status => [context.problem(`Copy ${place.path} (${place.repo || 'unknown repo'}): git cannot read it${status.problem ? `: ${status.problem}` : ''}`)]))));
    const branches = await Promise.all([...preparedByRepository].map(async ([repository, prepared]) => (
      { repository, lines: await describeBranchesOfTask(task, repository, prepared, branchFacts) })));

    const usedRepositories = new Set([...places.map(place => place.repository), ...branches.filter(({ lines }) => lines.length).map(({ repository }) => repository)]);
    const fetchLines = [...usedRepositories].filter(repository => repository && repository.fetchProblem)
      .map(repository => context.problem(`git fetch in ${repository.runIn} failed: ${repository.fetchProblem}. What git says about the server below may be old.`));
    const lines = [...fetchLines, ...copyLines.flat(), ...branches.flatMap(({ lines: branchLines }) => branchLines)];
    return lines.length ? lines : ['No copy or local branch of this task on this PC'];
  }

  // The user's finished task that a branch names
  const ownItems = new Map(list(sources.otherItems)
    .filter(item => (item.fields['System.AssignedTo'] || {}).id === sources.userId)
    .map(item => [item.id, item]));
  const describeNamedTasks = branch => [...ownItems.keys()].filter(id => containsNumber(branch || '', id))
    .map(id => `#${id} (${ownItems.get(id).fields['System.State']})`);

  // Copies of the configured repos whose branch names no open task, with commits on no server branch: maybe forgotten work.
  // Copies with only merge commits are trial merges, so they are only listed.
  async function otherLines() {
    const [placesByTask, preparedByRepository] = await Promise.all([placesPromise, preparedPromise]);
    const taskPaths = new Set([...placesByTask.values()].flat().map(place => normalizePath(place.path)));
    const onlyMerges = [];
    const perRepository = await Promise.all([...preparedByRepository].map(async ([repository, prepared]) => {
      const { commits, isTruncated, commitsProblem } = await prepared;
      if (commitsProblem) {
        context.problem(`Commits on no server branch in ${repository.runIn}: ${commitsProblem}`);
        return [];
      }
      const found = usableWorktrees(repository)
        .filter(worktree => !taskPaths.has(normalizePath(worktree.path)) && !namesTask(worktree.branch, openIds))
        .map(worktree => ({ worktree, own: commitsOnlyFrom(worktree.head, commits) }))
        .filter(({ own }) => own.length);
      onlyMerges.push(...found.filter(({ own }) => own.every(isMerge)).map(({ worktree }) => worktree.path));
      return found
        .filter(({ own }) => !own.every(isMerge))
        .map(({ worktree, own }) => {
          const work = own.filter(commit => !isMerge(commit));
          const merges = own.length - work.length;
          const named = describeNamedTasks(worktree.branch);
          return `Copy ${worktree.path} (${repository.repoName || 'unknown repo'}, ${worktree.branch ? `branch ${worktree.branch}` : 'detached HEAD'}): `
            + `${isTruncated ? 'at least ' : ''}${plural(work.length, 'commit')}${merges ? ` and ${plural(merges, 'merge commit')}` : ''} on no server branch, `
            + `the newest ${describeCommit(work[0], context.dates)}${named.length ? `; its branch names your task ${named.join(', ')}` : ''}`;
        });
    }));
    const lines = perRepository.flat();
    if (onlyMerges.length) lines.push(`Copies whose only commits on no server branch are merge commits (trial merges): ${onlyMerges.sort().join(', ')}`);
    return lines;
  }

  return { linesOfTask, otherLines, done: preparedPromise.then(prepared => Promise.all(prepared.values())) };
}

// ---------- Claude sessions ----------

function endsWithQuestion(text) {
  const lines = String(text).trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.length > 0 && /\?(?=[\s*_`)"'\]]|$)/.test(lines[lines.length - 1]);
}

// The last prompts and the last answer of a transcript's end. Its lines are written by Claude Code, see claudeSessions.js.
function readTranscriptTail({ text, isWholeFile }) {
  const lines = String(text).split('\n');
  if (!isWholeFile) lines.shift();
  const prompts = [];
  let answer = null;
  let lastKind = null;
  let question = null;
  let apiError = null;
  let lastAt = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object' || entry.isSidechain || !entry.message) continue;
    if (entry.type === 'user' && !entry.isMeta && !entry.isCompactSummary) {
      lastAt = entry.timestamp || lastAt;
      if (isToolResult(entry.message.content)) {
        lastKind = 'tool result';
        question = null;
        continue;
      }
      const prompt = readPrompt(entry.message.content);
      if (!prompt || prompt.startsWith('<')) continue;
      prompts.push({ text: prompt, at: entry.timestamp });
      lastKind = 'prompt';
      question = null;
      apiError = null;
    }
    if (entry.type === 'assistant') {
      const { message } = entry;
      lastAt = entry.timestamp || lastAt;
      if (entry.isApiErrorMessage || message.model === '<synthetic>') {
        apiError = textBlocks(message.content).join(' ') || apiError;
        continue;
      }
      apiError = null;
      for (const block of list(message.content)) {
        if (block.type === 'text' && block.text.trim()) {
          answer = answer && message.id && answer.id === message.id
            ? { ...answer, text: `${answer.text}\n\n${block.text.trim()}`, at: entry.timestamp }
            : { id: message.id, text: block.text.trim(), at: entry.timestamp };
          lastKind = 'answer';
        }
        if (block.type === 'tool_use') {
          lastKind = 'tool use';
          if (block.name === 'AskUserQuestion') question = oneLine(list(block.input && block.input.questions).map(item => item.question).join(' / ')) || 'a question';
          else if (block.name === 'ExitPlanMode') question = 'to approve its plan';
          else question = null;
        }
      }
    }
  }
  return { prompts: prompts.slice(-PROMPTS_SHOWN), answer, lastKind, question, apiError, lastAt };
}

async function readSessionTail(session, readTail) {
  let tail = await readTail(session.filePath, TAIL_BYTES);
  let found = readTranscriptTail(tail);
  if (found.prompts.length < PROMPTS_SHOWN && !tail.isWholeFile) {
    tail = await readTail(session.filePath, LONGER_TAIL_BYTES);
    found = readTranscriptTail(tail);
  }
  return found;
}

function describeSession(session, found, isNewest, dates) {
  const lastAt = found.lastAt || session.lastActivityAt;
  const lines = [`Session ${quote(session.title || '(no title)', LENGTH.title)}, id ${session.id}, last active ${dates.time(lastAt)}`];
  lines.push(...found.prompts.map(prompt => `  You ${dates.time(prompt.at)}: ${quote(prompt.text, LENGTH.prompt)}`));
  if (found.answer) {
    const asks = endsWithQuestion(found.answer.text) && found.lastKind === 'answer' ? ' (ends with a question to you)' : '';
    lines.push(`  Claude ${dates.time(found.answer.at)}: ${quote(found.answer.text, isNewest ? LENGTH.newestAnswer : LENGTH.olderAnswer, true)}${asks}`);
  }
  if (!found.prompts.length && !found.answer) lines.push('  No prompt or answer in the end of its transcript');
  if (found.question && found.lastKind === 'tool use') lines.push(`  Waits for your answer to its question: ${quote(found.question, LENGTH.question)}`);
  else if (found.apiError) lines.push(`  Its last request failed: ${quote(found.apiError, LENGTH.question)}`);
  else if (['prompt', 'tool result', 'tool use'].includes(found.lastKind)) lines.push('  Its last turn has no final answer: Claude still works, or it was stopped');
  return lines;
}

async function gatherSessionLines(task, readTail, context) {
  const sessions = [...list(task.sessions)]
    .sort((a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || '')))
    .slice(0, MAX_SESSIONS);
  if (!sessions.length) return ['No Claude session of this task was found'];
  const lines = await Promise.all(sessions.map(async (session, index) => {
    try {
      return describeSession(session, await readSessionTail(session, readTail), index === 0, context.dates);
    } catch (error) {
      return [context.problem(`Session ${quote(session.title || '(no title)', LENGTH.title)}, id ${session.id}: its transcript cannot be read: ${describeError(error)}`)];
    }
  }));
  return lines.flat();
}

// ---------- the whole answer ----------

/**
 * tasks: [{ key, title, itemIds, copies: [{ repo, path, branch }], sessions: [{ id, title, filePath, lastActivityAt }] }]
 * sources: what loadSources() returns. devops: a client from createDevopsClient.
 * Returns { linesByTask: Map<key, string[]>, otherLines: string[], problems: string[], gatheredAt, timings }.
 * otherLines are copies with commits on no server branch whose branch names no open task. Empty when there are none.
 * problems are the facts that could not be read, each once, for the page. The lines say the same where it matters.
 * timings are the milliseconds from the start until each part was done: devopsMs, fetchMs (0 without a fetch), gitMs, sessionsMs, totalMs.
 */
async function gatherCheckFacts({ tasks, sources, devops, git = runGitCommand, readFileTail: readTail = readFileTail, timeZone, now = Date.now }) {
  const startedAt = now();
  const timings = {};
  const devopsLimit = createLimit(DEVOPS_AT_ONCE);
  const gitLimit = createLimit(GIT_AT_ONCE);
  const problems = new Set();
  const context = {
    problem: line => {
      problems.add(line.trim());
      return line;
    },
    config: sources.config,
    userId: sources.userId,
    buildNames: new Map(list(sources.builds).filter(build => build.definition).map(build => [build.definition.id, build.definition.name])),
    dates: createDates(timeZone, startedAt),
    devops,
    ask: devopsLimit,
    // A fetch waits for the network, not for this PC, so it has its own limit
    git: (folder, args, options) => (args === FETCH_ARGS ? git(folder, args, options) : gitLimit(() => git(folder, args, options)))
  };
  const timed = (name, promise) => promise.finally(() => { timings[name] = now() - startedAt; });

  const workItems = createWorkItemSource(sources, tasks, context);
  const pullRequestsOf = createPullRequestSource(sources, context);
  const devopsByTask = new Map(tasks.map(task => [task.key, gatherDevopsLines(task, { workItems, pullRequestsOf }, context).catch(error => ({
    lines: [context.problem(`DevOps facts of task ${task.key}: ${describeError(error)}`)], branchFacts: []
  }))]));
  const devopsDone = timed('devopsMs', Promise.all(devopsByTask.values()));

  const gitFacts = gatherGitFacts({
    tasks, sources, git: context.git, context, timings, startedAt, now,
    branchFactsOf: async task => (await devopsByTask.get(task.key)).branchFacts
  });
  const gitByTask = new Map(tasks.map(task => [task.key, gitFacts.linesOfTask(task).catch(error => [context.problem(`git facts of task ${task.key}: ${describeGitError(error)}`)])]));
  const otherPromise = gitFacts.otherLines().catch(error => [context.problem(`Copies with commits on no server branch: ${describeGitError(error)}`)]);
  const gitDone = timed('gitMs', Promise.all([...gitByTask.values(), otherPromise, gitFacts.done]));

  const sessionsByTask = new Map(tasks.map(task => [task.key, gatherSessionLines(task, readTail, context)]));
  const sessionsDone = timed('sessionsMs', Promise.all(sessionsByTask.values()));

  await Promise.all([devopsDone, gitDone, sessionsDone]);
  const linesByTask = new Map();
  for (const task of tasks) {
    const [devopsFacts, gitLines, sessionLines] = await Promise.all([devopsByTask, gitByTask, sessionsByTask].map(byTask => byTask.get(task.key)));
    linesByTask.set(task.key, [...devopsFacts.lines, ...gitLines, ...sessionLines]);
  }
  timings.fetchMs = timings.fetchMs || 0;
  timings.totalMs = now() - startedAt;
  return { linesByTask, otherLines: await otherPromise, problems: [...problems], gatheredAt: new Date(startedAt).toISOString(), timings };
}

module.exports = { gatherCheckFacts, readTranscriptTail, readFileTail };
