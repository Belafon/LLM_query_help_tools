// What each Claude session does right now, for the marks on the pages: "Chat finished", "Chat waits for you".
// Reads no DevOps, so the pages can ask often.

// An older session is no news any more
const SHOWN_FOR_MS = 14 * 24 * 60 * 60 * 1000;
// Several windows ask at the same time
const SHARED_FOR_MS = 3000;
const RUNNER_TIMEOUT_MS = 1500;

/**
 * "working", "waiting" (for a permission or an answer), "finished", "stopped" (by a problem, such as the usage limit), or null when it is not
 * known. `runnerState` is the state in the chat of the page, when the runner knows the session.
 */
function findState(session, runnerState) {
  if (runnerState === 'waitingForYou') return 'waiting';
  // With a finished turn, only a menu is open in the terminal
  if (session.isWaiting && !session.isTurnFinished) return 'waiting';
  if (session.isWorking || runnerState === 'working' || runnerState === 'starting') return 'working';
  if (session.stoppedAt) return 'stopped';
  if (session.isTurnFinished) return 'finished';
  return runnerState === 'failed' || runnerState === 'interrupted' ? 'stopped' : null;
}

/** Returns { [session id]: { state, at, title } }. "at" is the time of the last message. */
function describeStates(sessions, runnerSessions, now) {
  const runnerStates = new Map(runnerSessions.map(({ id, state }) => [id, state]));
  return Object.fromEntries(sessions
    .filter(session => now - Date.parse(session.lastActivityAt) < SHOWN_FOR_MS)
    .map(session => [session.id, { state: findState(session, runnerStates.get(session.id)), at: session.stoppedAt || session.lastActivityAt, title: session.title }])
    .filter(([, { state }]) => state));
}

// Without the runner, only the chats of the page that wait for an answer may be missing
async function readRunnerSessions(runnerUrl) {
  try {
    const response = await fetch(`${runnerUrl}/sessions`, { signal: AbortSignal.timeout(RUNNER_TIMEOUT_MS) });
    const sessions = await response.json();
    return Array.isArray(sessions) ? sessions : [];
  } catch {
    return [];
  }
}

// `getFolders(workspaceId)` returns the desktop folders, `loadSessions(folders)` the sessions in them
function createSessionStates({ getFolders, loadSessions, runnerUrl, now = Date.now }) {
  const lastReads = new Map();

  async function read(workspaceId) {
    const [{ sessions }, runnerSessions] = await Promise.all([getFolders(workspaceId).then(loadSessions), readRunnerSessions(runnerUrl)]);
    return describeStates(sessions, runnerSessions, now());
  }

  return function getStates(workspaceId) {
    const last = lastReads.get(workspaceId);
    if (last && now() - last.startedAt < SHARED_FOR_MS) return last.states;
    const states = read(workspaceId);
    lastReads.set(workspaceId, { startedAt: now(), states });
    states.catch(() => lastReads.delete(workspaceId));
    return states;
  };
}

module.exports = { createSessionStates, describeStates, findState };
