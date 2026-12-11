// Starts a new Claude session for a task: shows the page what would be started, and starts it through the runner.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { containsNumber, linkedPullRequests, repoNameById, repoNameByRemoteUrl } = require('./taskModel');
const { GROUP_NAMES, idsOf, subtasksOf } = require('./taskKeys');
const { normalizePath } = require('./folderPaths');
const { changeJson } = require('./jsonFiles');
const { linkSessions } = require('./sessionLinks');
const { describeStatuses } = require('./statusView');
const { ConflictError, InputError, changeTaskSettings, changeLinkedSession } = require('./taskSettings');
const { readReportedLinks } = require('./workspaceFiles');
const { buildChoices } = require('./startPrompts');
const { listSkills } = require('./sessionSkills');
const { readHistory } = require('../taskStatus/statusHistory');
const { readDefaultMode } = require('../../claude-runner/claudeOptions');

const FLOW_SKILL = 'task-flow';
const RUNNER_TIMEOUT_MS = 30 * 1000;
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

const list = value => (Array.isArray(value) ? value : []);

// ---------- what is known about the task ----------

function findWork(task, { config: { repos }, openItems, pullRequests, branches, disk }) {
  const ids = idsOf(task.key);
  const namedByHand = subtasksOf(task.settings).flatMap(subtask => list(subtask.branches));
  const isBranchOfTask = branch => Boolean(branch) && (namedByHand.includes(branch) || ids.some(id => containsNumber(branch, id)));
  const openPullRequestIds = pullRequests.map(({ pullRequestId }) => pullRequestId);
  const otherPullRequests = openItems.filter(({ id }) => ids.includes(id))
    .flatMap(linkedPullRequests)
    .filter(({ id }) => !openPullRequestIds.includes(id))
    .map(({ id, repoId }) => ({ id, repo: repoNameById(repoId, repos) }));
  return {
    // A PR can be linked to both tasks of a joined one
    otherPullRequests: otherPullRequests.filter(({ id, repo }, index) => repo && otherPullRequests.findIndex(other => other.id === id) === index),
    branches: branches
      .map(({ repoId, name }) => ({ repo: repoNameById(repoId, repos), branch: name.replace('refs/heads/', '') }))
      .filter(({ branch }) => isBranchOfTask(branch)),
    existingCopies: disk.copies
      .filter(({ branch, remoteUrl }) => isBranchOfTask(branch) && repoNameByRemoteUrl(remoteUrl, repos))
      .map(({ remoteUrl, path: folder, branch }) => ({ repo: repoNameByRemoteUrl(remoteUrl, repos), path: folder, branch }))
  };
}

function findSessions(task, view, { sessionAnswer, openItems }, reportedLinks) {
  const links = linkSessions({
    tasks: [view], sessions: sessionAnswer.sessions, taskSettings: { [task.key]: task.settings }, reportedLinks, openIds: openItems.map(({ id }) => id)
  });
  return links.get(task.key).map(({ session }) => session);
}

function buildFacts({ workspace, task }, view, desktop, sources, reportedLinks) {
  const subtasks = subtasksOf(task.settings);
  const { branches, otherPullRequests, existingCopies } = findWork(task, sources);
  const sessions = findSessions(task, view, sources, reportedLinks);
  const [lastSession = null] = sessions;
  const history = readHistory(workspace, task.key);
  const describe = entries => describeStatuses({ history: entries, subtasks, sessions: [], lastReports: new Map() });
  const statuses = describe(history);
  // The prompt has separate lines for the subtasks, so here the status of the whole task comes first
  const status = describe(history.filter(({ subtask }) => !subtask)).task.status || statuses.task.status;
  // A session that was started a moment ago is not in the sources yet
  const hasLinkedSession = [task.settings, ...subtasks].some(({ sessions }) => list(sessions).length > 0);
  const isInOpenPullRequest = branch => view.pullRequests.some(pullRequest => pullRequest.repo === branch.repo && pullRequest.branch === branch.branch);
  return {
    task: view, status, lastSession, openSessions: sessions.filter(({ isOpen }) => isOpen), subtasks, otherPullRequests, existingCopies,
    subtaskStatuses: new Map([...statuses.subtasks].map(([id, part]) => [id, part.status])),
    notSplitReason: task.settings.notSplitReason,
    branches: branches.filter(branch => !isInOpenPullRequest(branch)),
    hasWork: Boolean(status || lastSession) || hasLinkedSession
      || [branches, otherPullRequests, existingCopies, view.pullRequests].some(found => found.length > 0),
    testDatabase: desktop.testDatabase
  };
}

// ---------- where the session runs ----------

// `repoFolders` are the same in every desktop folder, or a full path when all desktops share the repo.
// A folder that does not exist would make the runner refuse the start.
function listAdditionalDirectories({ skillsFolder, repoFolders }, desktop, existingCopies) {
  const folders = [
    skillsFolder,
    ...list(repoFolders).map(folder => path.resolve(desktop.folder, folder)),
    ...existingCopies.map(copy => copy.path)
  ].filter(Boolean).map(folder => folder.replace(/\\/g, '/'));
  const byName = new Map(folders.map(folder => [normalizePath(folder), folder]));
  byName.delete(normalizePath(desktop.folder));
  return [...byName.values()].filter(folder => fs.existsSync(folder));
}

function findDesktop(view, { config }, { settings }) {
  const { number } = view.desktop || view.suggestedDesktop || { number: settings.desktop };
  const desktop = list(config.desktops).find(candidate => candidate.number === number);
  if (!desktop) throw new InputError('This task is on no desktop yet. Choose one first.');
  return desktop;
}

// ---------- the start ----------

// The same checks as later when the session is linked, because then the session would run already
function checkSubtask({ workspace, task }, subtask) {
  changeLinkedSession('new-session', subtask)(structuredClone(task.settings));
  changeJson(path.join(workspace.folder, 'tasks.json'), () => {});
}

async function askRunner(runnerUrl, values) {
  let response;
  let answer;
  try {
    response = await fetch(`${runnerUrl}/sessions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values), signal: AbortSignal.timeout(RUNNER_TIMEOUT_MS)
    });
    answer = await response.json();
  } catch {
    throw new Error('The program that runs Claude did not answer. Try again, this cannot start the session twice.');
  }
  if (response.ok) return answer.id;
  throw response.status < 500 ? new InputError(answer.error) : new Error(answer.error);
}

// `context` is { workspaceId, workspace, task }. `requireRunner` starts the runner when needed and throws when that fails.
function createSessionStart({ cockpitDir, overview, requireRunner, runnerUrl, claudeSettingsFile = CLAUDE_SETTINGS }) {
  async function prepare(context) {
    const { workspaceId, task } = context;
    const pages = await overview.getPages(workspaceId);
    const sources = await overview.getSources(workspaceId);
    const { reportedLinks } = await readReportedLinks(cockpitDir, workspaceId);
    const view = GROUP_NAMES.flatMap(name => pages.tasks.groups[name]).find(({ key }) => key === task.key);
    if (!view) throw new InputError('This task is not one of your open tasks any more. Reload the page.');
    const desktop = findDesktop(view, context.workspace, task);
    const facts = buildFacts(context, view, desktop, sources, reportedLinks);
    return { facts, desktop, additionalDirectories: listAdditionalDirectories(context.workspace.config, desktop, facts.existingCopies) };
  }

  return {
    async describe(context, { subtask = null }) {
      const { facts, desktop, additionalDirectories } = await prepare(context);
      changeLinkedSession('new-session', subtask)(structuredClone(context.task.settings));
      const skills = await listSkills([desktop.folder, ...additionalDirectories]);
      if (!skills.some(({ name }) => name === FLOW_SKILL)) {
        throw new Error(`Claude would not find the skill ${FLOW_SKILL}. "skillsFolder" in workspace.json must be the folder that contains .claude/skills/${FLOW_SKILL}.`);
      }
      return {
        choices: buildChoices(facts, subtask),
        desktop: desktop.number,
        folder: desktop.folder,
        additionalDirectories,
        mode: readDefaultMode(claudeSettingsFile),
        skills,
        existingCopies: facts.existingCopies,
        lastStatus: facts.status
      };
    },

    async start(context, { prompt, desktop: preparedFor, mode, model, subtask = null, clientId }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      if (!preparedFor) throw new InputError('"desktop" is missing. Reload the page.');
      checkSubtask(context, subtask);
      const { facts, desktop, additionalDirectories } = await prepare(context);
      // The prompt names the test database of the desktop that it was prepared for
      if (preparedFor !== desktop.number) {
        throw new ConflictError(`The task is on another desktop now. Nothing was started. Check the prompt for desktop ${desktop.number}, then press Start Claude again.`);
      }
      await requireRunner();
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder, additionalDirectories, title: facts.task.title, prompt, mode, model, clientId
      });
      changeTaskSettings(context.workspace, context.task.key, changeLinkedSession(sessionId, subtask));
      return { sessionId };
    }
  };
}

module.exports = { createSessionStart };
