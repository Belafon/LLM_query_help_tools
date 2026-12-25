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
const {
  CHECK_TITLE, SESSIONS_IN_CHECK, buildChoices, titleOfSession, buildCheckInstructions, buildCheckFacts, buildMergeCheckPrompt, buildCommentFixPrompt
} = require('./startPrompts');
const { gatherCheckFacts } = require('./checkFacts');
const { createDevopsClient } = require('./devopsClient');
const { listSkills } = require('./sessionSkills');
const { readHistory } = require('../taskStatus/statusHistory');
const { readCheckSessions, saveCheckSession } = require('../taskStatus/sessionLinks');
const { readTasks } = require('../taskStatus/workspaces');
const { readDefaultMode, readEffortSettings, withStartEfforts } = require('../../claude-runner/claudeOptions');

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
    task: view, status, history, lastSession, sessions, openSessions: sessions.filter(({ isOpen }) => isOpen), subtasks, otherPullRequests, existingCopies,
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

// What the fact reader of a check needs about one task
const toCheckTask = ({ task, existingCopies, sessions }) => ({
  key: task.key,
  title: task.title,
  itemIds: task.items.map(({ id }) => id),
  copies: existingCopies,
  sessions: sessions.slice(0, SESSIONS_IN_CHECK).map(({ id, title, filePath, lastActivityAt }) => ({ id, title, filePath, lastActivityAt }))
});

// `context` is { workspaceId, workspace, task }. `requireRunner` starts the runner when needed and throws when that fails.
// `gatherFacts` and `createDevops` are replaced in tests.
function createSessionStart({
  cockpitDir, overview, requireRunner, runnerUrl, claudeSettingsFile = CLAUDE_SETTINGS, reviewsDir = path.join(cockpitDir, '..', 'reviews'),
  gatherFacts = gatherCheckFacts, createDevops = createDevopsClient
}) {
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

  // The facts of every active task, the most important first, for a session that checks them all
  async function prepareCheck(workspaceId, workspace) {
    const pages = await overview.getPages(workspaceId);
    const sources = await overview.getSources(workspaceId);
    const { reportedLinks } = await readReportedLinks(cockpitDir, workspaceId);
    const tasks = readTasks(workspace);
    const desktops = list(workspace.config.desktops);
    const facts = pages.tasks.groups.active.map(view => {
      const task = tasks.get(view.key) || { key: view.key, settings: {} };
      const desktop = desktops.find(({ number }) => number === (view.desktop && view.desktop.number)) || {};
      return buildFacts({ workspace, task }, view, desktop, sources, reportedLinks);
    });
    if (!facts.length) throw new InputError('You have no active task, so there is nothing to check.');
    // It changes no files, so it runs where it gets in the way the least
    const [emptiest] = [...pages.desktops.desktops].sort((a, b) => a.tasks.length - b.tasks.length || a.number - b.number);
    return { facts, sources, emptiestDesktop: emptiest && desktops.find(({ number }) => number === emptiest.number) };
  }

  const directoriesOfCheck = (workspace, desktop, facts) => (
    listAdditionalDirectories(workspace.config, desktop, facts.flatMap(({ existingCopies }) => existingCopies))
  );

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
        // The form shows the effort that a session gets for the chosen model, when the user does not choose one
        efforts: withStartEfforts(readEffortSettings(claudeSettingsFile)),
        skills,
        existingCopies: facts.existingCopies,
        lastStatus: facts.status
      };
    },

    // `choice` is the id of the chosen way to start, which names some sessions
    async start(context, { prompt, desktop: preparedFor, mode, model, effort, subtask = null, choice = null, clientId }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      if (!preparedFor) throw new InputError('"desktop" is missing. Reload the page.');
      checkSubtask(context, subtask);
      const { facts, desktop, additionalDirectories } = await prepare(context);
      // The prompt names the test database of the desktop that it was prepared for
      if (preparedFor !== desktop.number) {
        throw new ConflictError(`The task is on another desktop now. Nothing was started. Check the prompt for desktop ${desktop.number}, then press Start Claude again.`);
      }
      await requireRunner();
      const title = titleOfSession(facts.task, choice);
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder, additionalDirectories, title, prompt, mode, model, effort, clientId
      });
      changeTaskSettings(context.workspace, context.task.key, changeLinkedSession(sessionId, subtask));
      return { sessionId, title };
    },

    // A session for a decision on a PR that belongs to no open task, for example a PR of somebody else.
    // `workspace` is the opened workspace. The prompt has everything, so it does not use the flow skill.
    // `mode` is the permission mode, else the one of the user's settings.
    // The names of the skills that a session without a task finds on this desktop, so that a prompt can name them
    async listSkillNames(workspace, number) {
      const desktop = list(workspace.config.desktops).find(candidate => candidate.number === number);
      if (!desktop) return [];
      const skills = await listSkills([desktop.folder, ...listAdditionalDirectories(workspace.config, desktop, [])]);
      return [...new Set(skills.map(({ name }) => name))];
    },

    async startWithoutTask(workspace, { desktop: number, prompt, title, clientId, mode }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      if (typeof prompt !== 'string' || !prompt.trim()) throw new InputError('"prompt" is missing.');
      const desktop = list(workspace.config.desktops).find(candidate => candidate.number === number);
      if (!desktop) throw new InputError('This desktop does not exist. Reload the page.');
      await requireRunner();
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder,
        additionalDirectories: listAdditionalDirectories(workspace.config, desktop, []),
        title: String(title || 'Decision on a PR review comment'),
        prompt,
        mode: mode || readDefaultMode(claudeSettingsFile),
        clientId
      });
      return { sessionId, cwd: desktop.folder };
    },

    // What a session that checks all active tasks would get. `prompt` is only what it should do: the facts of the tasks
    // are read at the start, so that they are current. `lastCheck` is the newest such session, or null.
    async describeCheck(workspaceId, workspace) {
      const { facts, emptiestDesktop: desktop } = await prepareCheck(workspaceId, workspace);
      if (!desktop) throw new InputError('This workspace has no desktop where Claude could run.');
      return {
        prompt: buildCheckInstructions(workspaceId),
        taskCount: facts.length,
        desktop: desktop.number,
        folder: desktop.folder,
        mode: readDefaultMode(claudeSettingsFile),
        efforts: withStartEfforts(readEffortSettings(claudeSettingsFile)),
        lastCheck: readCheckSessions(workspace).pop() || null
      };
    },

    // The session reports the statuses of many tasks, but is linked to none of them: see isCheckSession
    async startCheck(workspaceId, workspace, { prompt, desktop: number, mode, model, effort, clientId }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      if (typeof prompt !== 'string' || !prompt.trim()) throw new InputError('"prompt" is missing.');
      const desktop = list(workspace.config.desktops).find(candidate => candidate.number === number);
      if (!desktop) throw new InputError('This desktop does not exist. Reload the page.');
      const { facts, sources } = await prepareCheck(workspaceId, workspace);
      // The slow part of a check was reading these one by one. Here they are read at once, before Claude starts.
      const [gathered] = await Promise.all([
        gatherFacts({ tasks: facts.map(toCheckTask), sources, devops: createDevops(workspace.config.devops) }),
        requireRunner()
      ]);
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder,
        additionalDirectories: directoriesOfCheck(workspace, desktop, facts),
        title: CHECK_TITLE,
        prompt: `${prompt.trim()}\n\n${buildCheckFacts(facts, gathered)}`,
        mode, model, effort, clientId
      });
      saveCheckSession(workspace, { id: sessionId, cwd: desktop.folder, title: CHECK_TITLE, startedAt: new Date().toISOString() });
      return { sessionId, cwd: desktop.folder, title: CHECK_TITLE };
    },

    // A separate session that only finds out whether a PR of the task can be merged and what is missing for it.
    // It is linked to the task, so the user finds it in the task's list of sessions.
    async checkMerge(context, { pullRequestId, clientId }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      const { facts, desktop, additionalDirectories } = await prepare(context);
      const pullRequest = facts.task.pullRequests.find(({ id }) => id === Number(pullRequestId));
      if (!pullRequest) throw new InputError('This PR is no longer an open PR of this task. Reload the page.');
      await requireRunner();
      const title = `Can PR ${pullRequest.id} be merged?`;
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder, additionalDirectories, title, prompt: buildMergeCheckPrompt(pullRequest, facts.task),
        mode: readDefaultMode(claudeSettingsFile), clientId
      });
      changeTaskSettings(context.workspace, context.task.key, changeLinkedSession(sessionId, null));
      return { sessionId, cwd: desktop.folder, title };
    },

    // A separate session that goes through the comments of a PR of the task that wait for the user's answer. It fixes,
    // pushes and replies by itself, so it runs in the user's usual permission mode. It is linked to the task.
    async fixComments(context, { pullRequestId, clientId }) {
      if (!clientId) throw new InputError('"clientId" is missing.');
      const { facts, desktop, additionalDirectories } = await prepare(context);
      const pullRequest = facts.task.pullRequests.find(({ id }) => id === Number(pullRequestId));
      if (!pullRequest) throw new InputError('This PR is no longer an open PR of this task. Reload the page.');
      if (!list(pullRequest.threads).some(thread => thread.isToAnswer)) {
        throw new InputError('No comment in this PR waits for your answer any more. Reload the page.');
      }
      await requireRunner();
      const skills = await listSkills([desktop.folder, ...additionalDirectories]);
      const prompt = buildCommentFixPrompt({
        pullRequest,
        task: facts.task,
        copy: facts.existingCopies.find(({ branch }) => branch === pullRequest.branch) || null,
        copyFolder: list(context.workspace.config.copyFolders)[0] || null,
        reviewStateFile: path.join(reviewsDir, 'review_state.json').replace(/\\/g, '/'),
        skillNames: skills.map(({ name }) => name)
      });
      const title = `Fix comments in PR ${pullRequest.id}`;
      const sessionId = await askRunner(runnerUrl, {
        cwd: desktop.folder, additionalDirectories, title, prompt, mode: readDefaultMode(claudeSettingsFile), clientId
      });
      changeTaskSettings(context.workspace, context.task.key, changeLinkedSession(sessionId, null));
      return { sessionId, cwd: desktop.folder, title };
    }
  };
}

// askRunner is also used by the Sessions page (backend/sessions/router.js)
module.exports = { createSessionStart, askRunner };
