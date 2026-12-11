// The browser can refuse to store anything, for example when its storage is full. The chat works without it.
function read(storage, name, fallback) {
  try {
    return JSON.parse(storage.getItem(name)) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(storage, name, value) {
  try {
    if (value === null || value.length === 0) storage.removeItem(name);
    else storage.setItem(name, JSON.stringify(value));
  } catch {}
}

const draftName = sessionId => `workChat.draft.${sessionId}`;
const unconfirmedName = sessionId => `workChat.unconfirmed.${sessionId}`;

export const readDraft = sessionId => read(localStorage, draftName(sessionId), '');
export const saveDraft = (sessionId, text) => write(localStorage, draftName(sessionId), text);

/**
 * Prompts whose arrival was not confirmed before the page was reloaded. They belong to this browser tab only.
 * Pictures are too large to be stored.
 */
export const readUnconfirmedPrompts = sessionId => read(sessionStorage, unconfirmedName(sessionId), []);
export const saveUnconfirmedPrompts = (sessionId, prompts) => write(
  sessionStorage,
  unconfirmedName(sessionId),
  prompts.map(({ clientId, text, at }) => ({ clientId, text, at, images: [], status: 'unconfirmed' })),
);

/** The session whose chat is open: { id, cwd, title, taskKey }. The list of sessions can be without it for a while. */
export const readOpenSession = () => read(sessionStorage, 'workChat.openSession', null);
export const saveOpenSession = session => write(sessionStorage, 'workChat.openSession', session);

/** The sessions that were started a moment ago. The tasks and the chat can be in two windows, and both need them. */
const STARTED_SESSIONS = 'workChat.startedSessions';
export const readStartedSessions = () => read(localStorage, STARTED_SESSIONS, []);
export const saveStartedSessions = sessions => write(localStorage, STARTED_SESSIONS, sessions);

/** Calls "onChange" when another window has saved started sessions. Returns the function that stops listening. */
export function listenToStartedSessions(onChange) {
  const handleStorage = ({ key }) => {
    if (key === STARTED_SESSIONS) onChange();
  };
  window.addEventListener('storage', handleStorage);
  return () => window.removeEventListener('storage', handleStorage);
}

/** The address of the desktop that this app window belongs to. */
export const readDesktopOfWindow = () => read(sessionStorage, 'workWindow.desktop', null);
export const saveDesktopOfWindow = path => write(sessionStorage, 'workWindow.desktop', path);

const startPromptsName = formName => `workChat.startPrompts.${formName}`;
const startTryName = taskName => `workChat.startTry.${taskName}`;

/** The prepared prompts that the user changed before the start, by the number of the desktop they are for. */
export const readStartPrompts = formName => read(sessionStorage, startPromptsName(formName), {});
export const saveStartPrompts = (formName, prompts) => write(sessionStorage, startPromptsName(formName), prompts);

/** The last start of a session that is not known to have succeeded: { clientId, prompt }. */
export const readStartTry = taskName => read(sessionStorage, startTryName(taskName), null);
export const saveStartTry = (taskName, startTry) => write(sessionStorage, startTryName(taskName), startTry);
