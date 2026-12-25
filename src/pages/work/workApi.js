import { BACKEND_URL } from '../../config/backend';
import { countOf } from './workTexts';

const START_COMMAND = 'Start it in the project folder with "npm run backend".';
const CHANGE_TIMEOUT_MS = 60 * 1000;
// A repo copy can have several 100,000 files.
const DELETE_TIMEOUT_MS = 10 * 60 * 1000;
// The backend stops the windows script after 105 seconds.
const WINDOWS_TIMEOUT_MS = 2 * 60 * 1000;
const TOO_OLD = 'The running backend is too old for this action. Restart the backend, then try again.';

// An answer without its main field comes from another version of the backend.
const MAIN_FIELDS = { tasks: 'groups', desktops: 'desktops', reviews: 'changes' };

const addressOf = (workspace, ...parts) => (
  [`${BACKEND_URL}/api/work`, ...[workspace, ...parts].map(encodeURIComponent)].join('/')
);

const asSentence = text => text.replace(/[.\s]*$/, '.');

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
    // Cancelled requests must stay recognizable for the caller.
    if (error instanceof DOMException) throw error;
    return null;
  }
}

async function fetchFromBackend(address, options, unreachableMessage) {
  try {
    return await fetch(address, { cache: 'no-store', ...options });
  } catch (error) {
    if (error instanceof DOMException) throw error;
    throw new Error(unreachableMessage);
  }
}

// ---------- Loading ----------

function describeFailedAnswer(status, reason) {
  if (reason) return `${asSentence(reason)} This page tries again every minute.`;
  // Express answers an unknown address with a plain 404 page, so no reason means the route itself is missing.
  if (status === 404) {
    return 'The running backend does not know this page yet, because it was started before the page was added. Restart the backend, then press Refresh.';
  }
  return `The backend could not load your tasks (error ${status}). The backend window shows the reason. This page tries again every minute.`;
}

/** Returns all projects that have work pages, as { id, name }. */
export async function fetchProjects(signal) {
  const response = await fetch(addressOf('workspaces'), { signal });
  return response.ok ? (await response.json()).workspaces : [];
}

/** Returns one part ("tasks", "desktops" or "reviews"), or throws an Error whose message can be shown to the user as it is. */
export async function fetchWorkData(workspace, part, { skipCache, signal } = {}) {
  const response = await fetchFromBackend(
    `${addressOf(workspace, part)}${skipCache ? '?refresh=1' : ''}`,
    { signal },
    `The backend of this app is not running or cannot be reached. ${START_COMMAND} This page tries again every minute.`,
  );
  const answer = await readJson(response);
  if (!response.ok) throw new Error(describeFailedAnswer(response.status, answer?.error));
  if (!answer?.[MAIN_FIELDS[part]]) {
    throw new Error('The backend sent an answer that this page cannot read. Restart the backend, then reload this page in the browser.');
  }
  return answer;
}

/** Returns the task with this key in its newest version, or null when no open task has this key any more. */
export async function fetchTask(workspace, key) {
  const { groups: { active = [], notStarted = [], waiting = [], parked = [] } } = await fetchWorkData(workspace, 'tasks');
  return [...active, ...notStarted, ...waiting, ...parked].find(task => task.key === key) || null;
}

async function fetchSmallPart(address, whatFailed) {
  const response = await fetchFromBackend(address, {}, `${whatFailed} The backend of this app cannot be reached.`);
  const answer = await readJson(response);
  if (response.status === 404 && !answer) throw new Error(TOO_OLD);
  if (!response.ok || !answer) {
    throw new Error(answer?.error ? asSentence(answer.error) : `${whatFailed} The backend window shows the reason (error ${response.status}).`);
  }
  return answer;
}

/** What each recent chat does right now: { [session id]: { state, at, title } }. */
export async function fetchSessionStates(workspace) {
  const answer = await fetchSmallPart(addressOf(workspace, 'session-states'), 'The states of the chats could not be loaded.');
  return answer.sessions || {};
}

/** Newest first. */
export async function fetchStatusHistory(workspace, key) {
  const answer = await fetchSmallPart(addressOf(workspace, 'tasks', key, 'status'), 'The history could not be loaded.');
  return answer.history || [];
}

/** What a new session of this task would get: the choices with their prompts, the folder, the skills. */
export const fetchSessionStart = (workspace, key, subtask) => (
  fetchSmallPart(
    `${addressOf(workspace, 'tasks', key, 'start')}${subtask ? `?${new URLSearchParams({ subtask })}` : ''}`,
    'The prompts for a new session could not be prepared.',
  )
);

export const fetchRanking = workspace => (
  fetchSmallPart(addressOf(workspace, 'rank'), 'The progress of the ranking could not be loaded.')
);

/** What is left on this PC of a finished task. Takes up to 20 seconds. */
export const fetchCleanup = (workspace, key) => (
  fetchSmallPart(addressOf(workspace, 'tasks', key, 'cleanup'), 'The list of what can be deleted could not be loaded.')
);

/** Returns the size of one copy or folder in bytes. */
export async function fetchCleanupSize(workspace, key, id) {
  const address = `${addressOf(workspace, 'tasks', key, 'cleanup', 'size')}?${new URLSearchParams({ id })}`;
  const { sizeBytes } = await fetchSmallPart(address, 'The size could not be measured.');
  return sizeBytes;
}

// ---------- Changes ----------

function describeRefusedChange(status, reason) {
  if (reason) return asSentence(reason);
  if (status === 404) return TOO_OLD;
  return `The backend could not do this (error ${status}). The backend window shows the reason.`;
}

/**
 * Throws an Error whose message can be shown to the user as it is. "isConflict" means that the backend has newer
 * data: somebody else changed the task, or only some of several joined tasks were changed.
 * "isRefused" means that nothing was changed.
 * "advice" says what to do when the answer got lost. Returns the answer of the backend.
 */
async function sendChange(method, address, body, advice = 'check it before you try again', timeoutMs = CHANGE_TIMEOUT_MS) {
  try {
    const response = await fetchFromBackend(
      address,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      },
      `The backend of this app cannot be reached, so it is not certain that this was done. ${START_COMMAND} Then ${advice}.`,
    );
    const answer = await readJson(response);
    if (response.ok) return answer;
    throw Object.assign(new Error(describeRefusedChange(response.status, answer?.error)), {
      isConflict: response.status === 409,
      isRefused: response.status < 500,
    });
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    throw new Error(`The backend did not answer within ${countOf(timeoutMs / 60000, 'minute')}, so it is not certain that this was done. Now ${advice}.`);
  }
}

/** "change" has exactly one setting, for example { desktop: 2 }. With a split, "basedOn" is the version it replaces. */
export const changeTask = (workspace, key, change) => (
  sendChange('PATCH', addressOf(workspace, 'tasks', key), change)
);

export const changeState = (workspace, task, { state, desktop, comment = '' }) => (
  sendChange('POST', addressOf(workspace, 'tasks', task.key, 'state'), {
    state,
    desktop,
    comment,
    expected: task.items.map(({ id, rev }) => ({ id, rev })),
  })
);

export const saveStatus = (workspace, key, status) => (
  sendChange('POST', addressOf(workspace, 'tasks', key, 'status'), status)
);

/**
 * Starts Claude for this task and returns the id of the new session. "start" is { prompt, desktop, mode, model, subtask,
 * clientId }. The same clientId never starts a second session. "isConflict" means that the task is on another desktop.
 */
export async function startSession(workspace, key, start) {
  const answer = await sendChange(
    'POST', addressOf(workspace, 'tasks', key, 'sessions'), start, 'press Start Claude again, this cannot start the session twice',
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Press Refresh and look for it in the list of sessions.');
  // An older backend does not say the title
  return { sessionId: answer.sessionId, title: answer.title || null };
}

/** What a session that checks all active tasks would get: { prompt, taskCount, desktop, folder, mode, efforts, lastCheck }. */
export const fetchTaskCheck = workspace => (
  fetchSmallPart(addressOf(workspace, 'task-check'), 'The prompt for the check of all tasks could not be prepared.')
);

/** Starts the session that checks all active tasks. Returns { sessionId, cwd, title }. The same clientId starts it once. */
// The backend first reads the facts of all active tasks, which can take a while
const CHECK_START_TIMEOUT_MS = 2 * 60 * 1000;

export async function startTaskCheck(workspace, start) {
  const answer = await sendChange(
    'POST', addressOf(workspace, 'task-check'), start, 'press Start Claude again, this cannot start the session twice', CHECK_START_TIMEOUT_MS,
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Open this dialog again: it offers the last check.');
  return answer;
}

/** Saves the user's label for a change of colleagues. "change" is { note, noteColor }, an empty note removes the label. */
export const changeReviewNote = (workspace, pullRequestIds, change) => (
  sendChange('PATCH', addressOf(workspace, 'reviews', 'note'), { pullRequestIds, ...change })
);

/** Lets Claude write the missing texts of the Reviews page, in the background. Returns { isRunning, problem }. */
export const startExplaining = workspace => sendChange('POST', addressOf(workspace, 'reviews', 'explain'), {}, 'reload the page');

/** Starts a session that reviews the PRs of one change together. Returns { sessionId, cwd, title }. */
export async function startReviewSession(workspace, pullRequestIds, title) {
  const answer = await sendChange(
    'POST',
    addressOf(workspace, 'reviews', 'sessions'),
    { pullRequestIds, title, clientId: crypto.randomUUID() },
    'press Refresh and look for the session in the list before you try again',
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Press Refresh and look for it in the list of sessions.');
  return answer;
}

/**
 * Starts a session that checks the answers to the user's comments in these PRs against the code, and resolves the
 * comments that are fixed. Returns { sessionId, cwd, title }.
 */
export async function startAnswerCheck(workspace, pullRequestIds, title) {
  const answer = await sendChange(
    'POST',
    addressOf(workspace, 'reviews', 'answer-checks'),
    { pullRequestIds, title, clientId: crypto.randomUUID() },
    'press Refresh and look for the session in the list before you try again',
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Press Refresh and look for it in the list of sessions.');
  return answer;
}

/** Starts a session that only finds out whether a PR of the task can be merged. Returns { sessionId, cwd, title }. */
export async function checkMerge(workspace, key, pullRequestId) {
  const answer = await sendChange(
    'POST',
    addressOf(workspace, 'tasks', key, 'merge-check'),
    { pullRequestId, clientId: crypto.randomUUID() },
    'press Refresh and look for the session in the list before you try again',
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Press Refresh and look for it in the list of sessions.');
  return answer;
}

/** Starts a session that goes through the comments of the user's own PR that wait for an answer. */
export async function fixComments(workspace, key, pullRequestId) {
  const answer = await sendChange(
    'POST',
    addressOf(workspace, 'tasks', key, 'comment-fix'),
    { pullRequestId, clientId: crypto.randomUUID() },
    'press Refresh and look for the session in the list before you try again',
  );
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Press Refresh and look for it in the list of sessions.');
  return answer;
}

/**
 * Deletes one item of the clean-up list and returns { result, reason }. The backend checks it again before.
 * "isLossConfirmed" is true when the user agreed to the findings of this item.
 */
export async function deleteCleanupItem(workspace, key, id, isLossConfirmed) {
  const answer = await sendChange(
    'POST',
    addressOf(workspace, 'tasks', key, 'cleanup'),
    { ids: [id], confirmLoss: isLossConfirmed ? [id] : [] },
    'press “Check everything again”',
    DELETE_TIMEOUT_MS,
  );
  return answer?.items?.[0] || { result: 'unknown', reason: 'The backend did not say what happened' };
}

const controlWindows = (workspace, ...command) => (
  sendChange('POST', addressOf(workspace, 'windows', ...command), {}, 'look which windows are open', WINDOWS_TIMEOUT_MS)
);

/** Opens the browser windows of one desktop, or of all without "number". Returns { ok, message }. */
export const openWindows = (workspace, number) => (
  number ? controlWindows(workspace, 'open', number) : controlWindows(workspace, 'open-all')
);

/** Brings the windows of a desktop to the front, and opens them when there are none. Returns { ok, message }. */
export const showWindows = (workspace, number) => controlWindows(workspace, 'show', number);

export const startRanking = workspace => sendChange('POST', addressOf(workspace, 'rank'), {});
