// Reads the cockpit's workspaces and tasks. Synchronous and with few imports, because the hook runs this for every prompt.
const fs = require('fs');
const path = require('path');
const { isInside } = require('../work/folderPaths');
const { readJson } = require('../work/jsonFiles');
const { repoNameByRemoteUrl } = require('../work/taskModel');
const { COCKPIT_DIR } = require('../work/workspaceFiles');
const { groupOfState, idsOf, isTaskKey, joinItems, keyOf, settingsOf, sharesNumber } = require('../work/taskKeys');

// Tests and the live test use their own folder
const cockpitDir = () => process.env.TASK_STATUS_FOLDER || COCKPIT_DIR;

const openWorkspace = folder => ({ folder, config: readJson(path.join(folder, 'workspace.json')) });

function listWorkspaces() {
  return fs.readdirSync(cockpitDir(), { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => openWorkspace(path.join(cockpitDir(), entry.name)))
    .filter(workspace => workspace.config);
}

// ---------- which sessions count ----------

const readText = filePath => (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '');

// In a worktree .git is a file that points to the real git folder, and that one points to the folder with the config
function readRemoteUrl(copyPath) {
  const dotGit = path.join(copyPath, '.git');
  const stats = fs.statSync(dotGit, { throwIfNoEntry: false });
  if (!stats) return null;
  const gitFolder = stats.isDirectory() ? dotGit : path.resolve(copyPath, (readText(dotGit).match(/^gitdir:\s*(.+)$/m) || ['', ''])[1].trim());
  const config = readText(path.join(gitFolder, readText(path.join(gitFolder, 'commondir')).trim(), 'config'));
  const origin = config.match(/\[remote "origin"\][^[]*?^\s*url\s*=\s*(.+)$/m);
  return origin ? origin[1].trim() : null;
}

function isInCopyOfRepo(folder, repos) {
  for (let current = path.resolve(folder); ; current = path.dirname(current)) {
    if (repoNameByRemoteUrl(readRemoteUrl(current), repos)) return true;
    if (current === path.dirname(current)) return false;
  }
}

function containsAnyFolder({ config }, folders) {
  return folders.some(folder => (config.desktops || []).some(desktop => isInside(folder, desktop.folder)))
    || folders.some(folder => isInCopyOfRepo(folder, config.repos || []));
}

// ---------- tasks ----------

// Returns the tasks by key, joined in the same way as on the pages
function readTasks({ folder, config }) {
  const { tasks: ranked = {}, doneTogether, togetherTitles = {} } = readJson(path.join(folder, 'priorities.json')) || {};
  const { tasks: settings = {} } = readJson(path.join(folder, 'tasks.json')) || {};
  const openTasks = readJson(path.join(folder, 'open-tasks.json'));
  const open = openTasks || {};

  const numbers = [...Object.keys(ranked), ...Object.keys(open), ...Object.keys(settings)].filter(isTaskKey).flatMap(idsOf);
  const items = [...new Set(numbers)].map(id => ({ id, title: (ranked[id] && ranked[id].title) || (open[id] && open[id].title) || '' }));
  const groupOf = ({ id }) => {
    if (!openTasks) return 'not known yet';
    return open[id] ? groupOfState(open[id].state, config.stateGroups) : 'not open';
  };

  return new Map(joinItems(items, doneTogether, groupOf).map(members => {
    const key = keyOf(members.map(item => item.id));
    const title = togetherTitles[key] || members.map(item => item.title).filter(Boolean).join(' / ');
    const isOpen = members.some(({ id }) => open[id]);
    return [key, { key, title, isOpen, isFinished: Boolean(openTasks) && !isOpen, settings: settingsOf(settings, key) }];
  }));
}

// Accepts a whole key or one number of it, with or without #
function findTask(tasks, keyOrNumber) {
  const wanted = String(keyOrNumber).trim().replace(/^#/, '');
  if (!isTaskKey(wanted)) return null;
  return tasks.get(wanted) || [...tasks.values()].find(task => sharesNumber(task.key, wanted)) || null;
}

module.exports = { cockpitDir, openWorkspace, listWorkspaces, containsAnyFolder, readTasks, findTask };
