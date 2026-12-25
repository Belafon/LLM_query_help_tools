// Decides what Claude is told at SessionStart, UserPromptSubmit and Stop. Null means: say nothing.
const { findTaskNumbers } = require('../work/taskModel');
const { listWorkspaces, containsAnyFolder, readTasks, findTask } = require('./workspaces');
const { findLinkedTasks, isRefused, readMention, saveMention } = require('./sessionLinks');
const { readHistory } = require('./statusHistory');
const { hasUnreportedWork } = require('./transcript');
const { sessionContext, mentionContext, reminder, mentionReminder } = require('./messages');

const MAX_TASKS_IN_PROMPT = 3;

function lastReport({ workspace, sessionId }, task) {
  return readHistory(workspace, task.key).filter(status => status.sessionId === sessionId).pop() || null;
}

// The task that the session reported last comes first
function sortByLastReport(session, tasks) {
  const reportedAt = new Map(tasks.map(task => [task, (lastReport(session, task) || { at: '' }).at]));
  return [...tasks].sort((a, b) => reportedAt.get(b).localeCompare(reportedAt.get(a)));
}

// Nobody follows a finished task any more, so its session is not asked to report
const withoutFinished = tasks => tasks.filter(task => !task.isFinished);

function onSessionStart(session) {
  const [current, ...others] = sortByLastReport(session, withoutFinished(session.linkedTasks));
  if (!current) return null;
  const status = readHistory(session.workspace, current.key).filter(entry => entry.now).pop() || null;
  return sessionContext(session.sessionId, current, status, others);
}

// A mentioned task is not linked. "Same bug as in #4351?" does not mean that the session works on it.
function onPrompt({ workspace, tasks, sessionId, linkedTasks }, { prompt }) {
  // The background from the Sessions page names the tasks of other sessions
  const typedText = String(prompt).replace(/<(task-notification|system-reminder|session-library-context)\b[\s\S]*?(<\/\1>|$)/g, '');
  const named = new Set(findTaskNumbers(typedText).map(number => findTask(tasks, number)).filter(Boolean));
  if (named.size > MAX_TASKS_IN_PROMPT) return null;
  const mentioned = [...named].filter(task => !linkedTasks.includes(task) && !isRefused(task, sessionId));
  if (!mentioned.length) return null;

  const keys = mentioned.map(task => task.key);
  const earlier = readMention(workspace, sessionId);
  saveMention(workspace, sessionId, { tasks: keys, isAsked: false });
  const isKnownToClaude = earlier && keys.every(key => earlier.tasks.includes(key));
  return isKnownToClaude ? null : mentionContext(sessionId, mentioned);
}

function findMentionToAskAbout({ workspace, tasks, sessionId, linkedTasks }) {
  const mention = readMention(workspace, sessionId);
  if (!mention || mention.isAsked) return [];
  return [...new Set(mention.tasks.map(key => findTask(tasks, key)))].filter(task => task && !linkedTasks.includes(task));
}

function onStop(session, input) {
  const { workspace, sessionId, linkedTasks } = session;
  const isWaitingForBackgroundWork = (input.background_tasks || []).length > 0;
  if (input.stop_hook_active || isWaitingForBackgroundWork) return null;
  const mentioned = findMentionToAskAbout(session);
  const tasksToReport = withoutFinished(linkedTasks);
  if (!tasksToReport.length && !mentioned.length) return null;

  // A report for a task that is finished since then explains the work too
  const [current] = sortByLastReport(session, linkedTasks);
  const report = current && lastReport(session, current);
  if (!hasUnreportedWork(input.transcript_path, report ? report.at : null)) return null;

  if (mentioned.length) saveMention(workspace, sessionId, { tasks: mentioned.map(task => task.key), isAsked: true });
  return tasksToReport.length ? reminder(sessionId, [...tasksToReport, ...mentioned]) : mentionReminder(sessionId, mentioned);
}

const HANDLERS = { SessionStart: onSessionStart, UserPromptSubmit: onPrompt, Stop: onStop };

function answerHook(input) {
  const handle = HANDLERS[input.hook_event_name];
  const isSubagent = Boolean(input.agent_id);
  if (!handle || isSubagent) return null;

  // Claude can change the current folder during a session. The project folder stays.
  const folders = [input.cwd, process.env.CLAUDE_PROJECT_DIR].filter(Boolean);
  const workspace = listWorkspaces().find(candidate => containsAnyFolder(candidate, folders));
  if (!workspace) return null;

  const tasks = readTasks(workspace);
  const sessionId = input.session_id;
  return handle({ workspace, tasks, sessionId, linkedTasks: findLinkedTasks(workspace, tasks, sessionId) }, input);
}

module.exports = { answerHook };
