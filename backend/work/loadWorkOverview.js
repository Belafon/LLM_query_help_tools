const path = require('path');
const { createDevopsClient } = require('./devopsClient');
const { listEntries } = require('./copiesOnDisk');
const { readCopyStates } = require('./copyStates');
const { createSessionSource, createTranscriptReader, claudeConfigDir } = require('./claudeSessions');
const { readWorkspaceConfig, readPriorities, readTaskSettings, readReportedLinks } = require('./workspaceFiles');
const { buildTaskOverview, idsToLookUp, linkedPullRequests, repoNameById } = require('./taskModel');
const { buildDesktopOverview, findCopiesOfActiveItems } = require('./desktopModel');
const { readLastSeen } = require('./afterLoad');
const { groupOfState } = require('./taskKeys');
const { findItemsToRank } = require('./rankingModel');
const { readHistory, readLastReports } = require('../taskStatus/statusHistory');
const { readReportParts } = require('./reviewReports');

const LOOKED_UP_FIELDS = ['System.Title', 'System.State', 'System.TeamProject', 'System.AssignedTo'];

// Kept between loads, because it remembers what it has already read. The Sessions page reads the same files, so it shares it.
const readTranscripts = createTranscriptReader(path.join(claudeConfigDir(), 'projects'));
const loadSessions = createSessionSource({ readSessions: readTranscripts });

// ---------- DevOps ----------

function openItemsQuery(finishedStates) {
  const states = finishedStates.map(state => `'${state.replace(/'/g, "''")}'`).join(', ');
  return `SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN (${states})`;
}

async function loadPullRequestsWithThreads(devops, userId) {
  const pullRequests = await devops.getActivePullRequests(userId);
  return Promise.all(pullRequests.map(async pullRequest => ({
    ...pullRequest,
    threads: await devops.getThreads(pullRequest.repository.id, pullRequest.pullRequestId)
  })));
}

async function loadOwnBranches(devops, repos, userId) {
  const perRepo = await Promise.all(repos.map(async repo => (await devops.getBranches(repo.id))
    .filter(ref => ref.creator && ref.creator.id === userId)
    .map(ref => ({ repoId: repo.id, name: ref.name }))));
  return perRepo.flat();
}

async function loadOpenItems(devops, finishedStates) {
  return devops.getWorkItemsWithRelations(await devops.queryWorkItemIds(openItemsQuery(finishedStates)));
}

// A work item also links to its merged and abandoned PRs. `pullRequests` has only the open ones.
function findFinishedPullRequests(openItems, pullRequests, repos) {
  const openPullRequestIds = new Set(pullRequests.map(pullRequest => pullRequest.pullRequestId));
  return openItems.flatMap(item => linkedPullRequests(item)
    .filter(link => !openPullRequestIds.has(link.id))
    .map(link => ({ taskId: item.id, repo: repoNameById(link.repoId, repos) })));
}

// ---------- problems ----------

const joinProblems = problems => problems.filter(Boolean).join(' ') || null;

function describeUnreadableFolders(folders) {
  return folders.length ? `These folders cannot be read, so leftover files in them are not listed: ${folders.join(', ')}.` : null;
}

function describeSessionProblems({ unreadable, isOpenStateKnown }) {
  return [
    unreadable ? `${unreadable} Claude session${unreadable === 1 ? '' : 's'} cannot be read, so the lists of sessions may be incomplete.` : null,
    isOpenStateKnown ? null : 'Claude did not say which sessions are open, so all of them are shown as not open.'
  ];
}

// ---------- what comes from DevOps, the disk and Claude ----------

// A build answer is only used for the line "what happened last", so the page works without it
async function loadBuilds(devops, pullRequests) {
  const projects = [...new Set(pullRequests.map(pullRequest => pullRequest.repository.project.name))];
  return (await Promise.all(projects.map(project => devops.getPullRequestBuilds(project).catch(() => [])))).flat();
}

// Pull requests that were open at the last load. One request for each, and only once.
async function loadGonePullRequests(devops, pullRequests, lastSeen) {
  const openIds = pullRequests.map(pullRequest => pullRequest.pullRequestId);
  const goneIds = Object.keys((lastSeen && lastSeen.pullRequests) || {}).map(Number).filter(id => !openIds.includes(id));
  return (await Promise.all(goneIds.map(id => devops.getPullRequest(id).catch(() => null)))).filter(Boolean);
}

// The PRs that active tasks link to, except the user's open ones, which are loaded already. They tell a task whose PRs are
// merged from a task without any PR. One that cannot be read is left out, and the page then does not say how far the task is.
async function loadLinkedPullRequests(devops, openItems, pullRequests, stateGroups) {
  const openIds = pullRequests.map(pullRequest => pullRequest.pullRequestId);
  const linkedIds = openItems
    .filter(item => groupOfState(item.fields['System.State'], stateGroups) === 'active')
    .flatMap(linkedPullRequests)
    .map(link => link.id);
  const missingIds = [...new Set(linkedIds)].filter(id => !openIds.includes(id));
  return (await Promise.all(missingIds.map(id => devops.getPullRequest(id).catch(() => null)))).filter(Boolean);
}

// The slow part. It is kept between requests, and the local files are put on top of it for every request.
async function loadSources(cockpitDir, workspaceId) {
  const config = await readWorkspaceConfig(cockpitDir, workspaceId);
  const lastSeen = readLastSeen(path.join(cockpitDir, workspaceId));
  const desktopFolders = (config.desktops || []).map(desktop => desktop.folder);
  const devops = createDevopsClient(config.devops);
  const userIdPromise = devops.getMyUserId();
  const pullRequestsPromise = userIdPromise.then(id => loadPullRequestsWithThreads(devops, id));
  const itemsAndCopiesPromise = Promise.all([
    loadOpenItems(devops, config.devops.finishedStates),
    listEntries(config.copyFolders, desktopFolders),
    readTaskSettings(cockpitDir, workspaceId)
  ]);

  const [userId, [openItems, disk], otherItems, copyStates, pullRequests, linkedPullRequestsOfActive, builds, gonePullRequests, branches, sessionAnswer] = await Promise.all([
    userIdPromise,
    itemsAndCopiesPromise,
    // One call for parents, children and the tasks whose numbers are in folder names
    itemsAndCopiesPromise.then(([items, { entries }]) => devops.getWorkItemFields(idsToLookUp(items, entries), LOOKED_UP_FIELDS)),
    itemsAndCopiesPromise.then(([items, { copies }, { taskSettings }]) =>
      readCopyStates(findCopiesOfActiveItems(items, copies, { stateGroups: config.stateGroups, taskSettings }))),
    pullRequestsPromise,
    Promise.all([itemsAndCopiesPromise, pullRequestsPromise]).then(([[items], open]) => loadLinkedPullRequests(devops, items, open, config.stateGroups)),
    pullRequestsPromise.then(open => loadBuilds(devops, open)),
    pullRequestsPromise.then(open => loadGonePullRequests(devops, open, lastSeen)),
    userIdPromise.then(id => loadOwnBranches(devops, config.repos, id)),
    loadSessions(desktopFolders)
  ]);

  return {
    config, userId, openItems, otherItems, disk, copyStates, pullRequests, linkedPullRequestsOfActive, builds, gonePullRequests, branches, sessionAnswer,
    fetchedAt: new Date().toISOString()
  };
}

// ---------- the answers for all pages ----------

// A split that was just saved can name branches whose copies were not needed before
async function addMissingCopyStates({ config, openItems, disk, copyStates }, taskSettings) {
  const missing = findCopiesOfActiveItems(openItems, disk.copies, { stateGroups: config.stateGroups, taskSettings })
    .filter(copy => !copyStates.has(copy.path));
  for (const [copyPath, state] of await readCopyStates(missing)) copyStates.set(copyPath, state);
}

function listTargetStates({ stateGroups }) {
  return [...new Set([...Object.values(stateGroups).flat(), 'Resolved'])];
}

async function buildWorkOverview(cockpitDir, workspaceId, sources) {
  const { config, userId, openItems, otherItems, disk, copyStates, pullRequests, linkedPullRequestsOfActive, branches, sessionAnswer, fetchedAt } = sources;
  const workspace = { folder: path.join(cockpitDir, workspaceId), config };
  const [ranking, settings, links] = await Promise.all([readPriorities, readTaskSettings, readReportedLinks].map(read => read(cockpitDir, workspaceId)));
  const { priorities } = ranking;
  const { taskSettings } = settings;
  await addMissingCopyStates(sources, taskSettings);
  // The review reports are in user_data/reviews, next to the cockpit folder
  const reports = readReportParts(path.join(cockpitDir, '..', 'reviews'));

  const { groups, ...counts } = buildTaskOverview({
    config, userId, priorities, taskSettings, pullRequests, linkedPullRequestsOfActive, branches, openItems, otherItems, diskEntries: disk.entries,
    reportParts: reports.parts
  });
  const { desktops, assigned, statuses } = buildDesktopOverview({
    config, groups, priorities, taskSettings, branches, copyStates,
    copies: disk.copies,
    sessions: sessionAnswer.sessions,
    reportedLinks: links.reportedLinks,
    histories: new Map(groups.active.map(task => [task.key, readHistory(workspace, task.key)])),
    lastReports: readLastReports(workspace),
    finishedPullRequests: findFinishedPullRequests(openItems, pullRequests, config.repos),
    openIds: openItems.map(item => item.id),
    now: Date.now()
  });

  // The sessions that the Desktop page shows, for the marks of their chats on My work
  const sessionIds = new Map(desktops.flatMap(desktop => desktop.tasks).map(task => [
    task.key, [task, ...(task.split ? task.split.subtasks : [])].flatMap(part => part.sessions.map(({ id }) => id))
  ]));

  const head = { workspace: { id: workspaceId, name: config.name || workspaceId }, fetchedAt };
  return {
    tasks: {
      ...head,
      problem: joinProblems([ranking.problem, settings.problem, describeUnreadableFolders(disk.unreadableFolders), ...reports.problems]),
      ...counts,
      ranking: { toRank: findItemsToRank({ groups, openItems, priorities }).length },
      targetStates: listTargetStates(config),
      groups: {
        ...groups,
        active: groups.active.map(task => ({ ...task, ...statuses.get(task.key), desktop: assigned.get(task.key), sessionIds: sessionIds.get(task.key) || [] })),
        notStarted: groups.notStarted.map(task => ({ ...task, suggestedDesktop: assigned.get(task.key) }))
      }
    },
    desktops: {
      ...head,
      problem: joinProblems([ranking.problem, settings.problem, links.problem, ...describeSessionProblems(sessionAnswer)]),
      desktops
    }
  };
}

// Only the Claude sessions of these folders, with the same reader that remembers what it has read
const loadClaudeSessions = folders => loadSessions(folders);

// The sessions of all project folders, for the Sessions page
const loadAllClaudeSessions = () => loadSessions(null);

module.exports = { loadSources, buildWorkOverview, listTargetStates, loadClaudeSessions, loadAllClaudeSessions };
