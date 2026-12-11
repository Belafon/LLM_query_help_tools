// What is written to the workspace folder after each successful load from DevOps
const path = require('path');
const { readJson, writeJson, changeJson } = require('./jsonFiles');
const { addMissingHashes } = require('./rankingModel');
const { findDevopsEvents } = require('./devopsEvents');
const { repoNameById } = require('./taskModel');
const { GROUP_NAMES } = require('./taskKeys');
const { appendStatus } = require('../taskStatus/statusHistory');

const lastSeenFile = folder => path.join(folder, 'last-seen.json');

// Both files are written only here, so a damaged one is just written again
function readOwnFile(filePath) {
  try {
    return readJson(filePath);
  } catch {
    return null;
  }
}

function writeIfChanged(filePath, content) {
  if (JSON.stringify(readOwnFile(filePath)) !== JSON.stringify(content)) writeJson(filePath, content);
}

const readLastSeen = folder => readOwnFile(lastSeenFile(folder));

// So that the hooks know tasks without a ranking too
function saveOpenTasks(folder, tasks) {
  const items = tasks.flatMap(task => task.items);
  writeIfChanged(path.join(folder, 'open-tasks.json'), Object.fromEntries(items.map(({ id, title, state }) => [id, { title, state }])));
}

function recordDevopsEvents(workspace, tasks, { pullRequests, gonePullRequests, builds, userId, config }) {
  const { events, nextSeen } = findDevopsEvents({
    lastSeen: readLastSeen(workspace.folder), pullRequests, gonePullRequests, builds, userId, now: new Date().toISOString(),
    taskKeyOf: ({ pullRequestId }) => (tasks.find(task => task.pullRequests.some(({ id }) => id === pullRequestId)) || {}).key,
    repoNameOf: ({ repository }) => repoNameById(repository.id, config.repos) || repository.name
  });
  // First what was seen: a missing event is better than the same one every minute
  writeIfChanged(lastSeenFile(workspace.folder), nextSeen);
  for (const { task, at, last } of events) appendStatus(workspace, task, { at, subtask: null, source: 'devops', last });
}

// The pages still work when one of these fails, for example because a file is open elsewhere
function attempt(what, action) {
  try {
    action();
  } catch (error) {
    console.error(`${what} failed:`, error.message);
  }
}

function rememberLoad(folder, sources, groups) {
  const tasks = GROUP_NAMES.flatMap(name => groups[name]);
  attempt('Saving the list of open tasks', () => saveOpenTasks(folder, tasks));
  attempt('Saving the hashes of the ranked tasks', () =>
    changeJson(path.join(folder, 'priorities.json'), priorities => addMissingHashes(priorities, sources.openItems)));
  attempt('Recording what happened in DevOps', () => recordDevopsEvents({ folder }, tasks, sources));
}

module.exports = { readLastSeen, rememberLoad };
