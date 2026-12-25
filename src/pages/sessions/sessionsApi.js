import { BACKEND_URL } from '../../config/backend';
import { countOf } from '../work/workTexts';

/*
 * The backend of the Sessions page: /api/sessions. Every function throws an Error whose message can be shown to the
 * user as it is. "isConflict" means that the backend has newer data, for example for an undo that is too late.
 */
const START_COMMAND = 'Start it in the project folder with "npm run backend".';
const TOO_OLD = 'The running backend does not know the Sessions page yet, because it was started before the page was added. Restart the backend, then reload this page.';
const CHANGE_TIMEOUT_MS = 60 * 1000;
// Starting Claude can take a while on the first start of the program that runs it
const START_TIMEOUT_MS = 2 * 60 * 1000;

const addressOf = (...parts) => [`${BACKEND_URL}/api/sessions`, ...parts.map(encodeURIComponent)].join('/');

const asSentence = text => text.replace(/[.\s]*$/, '.');

function timeoutSignal(ms) {
  if (AbortSignal.timeout) return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException('The time is up', 'TimeoutError')), ms);
  return controller.signal;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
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

function describeRefusal(status, answer, whatFailed) {
  if (answer?.error) return asSentence(answer.error);
  // Express answers an unknown address with a plain 404 page
  if (status === 404) return TOO_OLD;
  return `${whatFailed} The backend window shows the reason (error ${status}).`;
}

async function getFromBackend(address, whatFailed, { signal } = {}) {
  const response = await fetchFromBackend(
    address,
    { signal },
    `${whatFailed} The backend of this app is not running or cannot be reached. ${START_COMMAND}`,
  );
  const answer = await readJson(response);
  if (!response.ok || !answer) {
    throw Object.assign(new Error(describeRefusal(response.status, answer, whatFailed)), { isConflict: response.status === 409 });
  }
  return answer;
}

async function sendChange(method, address, body, { timeoutMs = CHANGE_TIMEOUT_MS, whatFailed = 'This could not be saved.' } = {}) {
  try {
    const response = await fetchFromBackend(
      address,
      {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: timeoutSignal(timeoutMs),
      },
      `The backend of this app cannot be reached, so this was not done. ${START_COMMAND}`,
    );
    const answer = await readJson(response);
    if (response.ok) return answer || {};
    throw Object.assign(new Error(describeRefusal(response.status, answer, whatFailed)), {
      isConflict: response.status === 409,
      isRefused: response.status < 500,
    });
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    throw new Error(`The backend did not answer within ${countOf(Math.round(timeoutMs / 60000), 'minute')}, so it is not certain that this was done. Reload the page and look before you try again.`);
  }
}

// ---------- The library ----------

/**
 * { folders, sessions, unsortedCount, sort, devops }, see the plan in user_data/cockpit/sessions-page.md.
 * The caller cancels it with "signal", also after its own time limit.
 */
export async function fetchLibrary({ signal } = {}) {
  const answer = await getFromBackend(addressOf('library'), 'The sessions could not be loaded.', { signal });
  if (!Array.isArray(answer.folders) || !Array.isArray(answer.sessions)) {
    throw new Error('The backend sent an answer that this page cannot read. Restart the backend, then reload this page.');
  }
  return answer;
}

// ---------- Folders ----------

/** Returns { folder, undo }. */
export const createFolder = ({ parentId, name, description }) => (
  sendChange('POST', addressOf('folders'), { parentId: parentId || null, name, ...(description && { description }) }, { whatFailed: 'The folder could not be created.' })
);

/** "change" is { name }, { description } or { parentId }. Returns { undo }. */
export const changeFolder = (id, change) => sendChange('PATCH', addressOf('folders', id), change);

/** Its sessions and subfolders go to the parent. Returns { undo }. */
export const deleteFolder = id => sendChange('DELETE', addressOf('folders', id), {}, { whatFailed: 'The folder could not be deleted.' });

/** "reference" is { kind?, value, label?, isWorkFolder? }; without "kind" the backend recognises it. Returns { reference, undo }. */
export const addReference = (folderId, reference) => (
  sendChange('POST', addressOf('folders', folderId, 'references'), reference, { whatFailed: 'The reference could not be added.' })
);

/** "change" is { isWorkFolder } or { label }. Returns { undo }. */
export const changeReference = (folderId, referenceId, change) => (
  sendChange('PATCH', addressOf('folders', folderId, 'references', referenceId), change)
);

export const deleteReference = (folderId, referenceId) => (
  sendChange('DELETE', addressOf('folders', folderId, 'references', referenceId), {}, { whatFailed: 'The reference could not be removed.' })
);

// ---------- Sessions ----------

/** "folderId" null moves them to "Not sorted yet". Returns { undo }. */
export const moveSessions = (sessionIds, folderId) => (
  sendChange('POST', addressOf('move'), { sessionIds, folderId: folderId || null }, { whatFailed: 'The sessions could not be moved.' })
);

/** Returns { undo }. */
export const changeAbout = (sessionId, about) => sendChange('PATCH', addressOf('sessions', sessionId), { about });

/** Claude writes the about line again. */
export const describeAgain = sessionId => (
  sendChange('POST', addressOf('sessions', sessionId, 'describe'), {}, { timeoutMs: START_TIMEOUT_MS, whatFailed: 'Claude could not describe the session.' })
);

/** Takes back one change. A 409 has a plain message, for example when the change can no longer be undone. */
export const undoChange = undo => sendChange('POST', addressOf('undo'), { undo }, { whatFailed: 'This could not be undone.' });

// ---------- Sorting ----------

/** Returns the SortState. */
export const startSorting = () => sendChange('POST', addressOf('sort'), {}, { whatFailed: 'Sorting could not start.' });
export const cancelSorting = () => sendChange('POST', addressOf('sort', 'cancel'), {}, { whatFailed: 'Sorting could not be stopped.' });
export const undoSorting = () => sendChange('POST', addressOf('sort', 'undo'), {}, { whatFailed: 'The last sort could not be undone.' });

// ---------- Files and folders on disk ----------

/** { path, parent, entries: [{ name, path, isFolder }], roots, known }. Without "path": the roots and known folders. */
export function browse(path, withFiles) {
  const query = new URLSearchParams({ ...(path && { path }), ...(withFiles && { files: '1' }) }).toString();
  return getFromBackend(`${addressOf('browse')}${query ? `?${query}` : ''}`, 'This folder cannot be shown.');
}

/** Opens a folder, or the folder of a file, in Explorer or the file manager of Linux. */
export const openFolder = path => sendChange('POST', addressOf('open-folder'), { path }, { whatFailed: 'The folder could not be opened.' });

// ---------- New sessions ----------

/** "body" is { folderId, references }. Returns { text, cwd, cwdSource, cwdSourceText, additionalDirectories }. */
export const fetchContext = body => sendChange('POST', addressOf('context'), body, { whatFailed: 'What Claude gets could not be prepared.' });

/**
 * Starts Claude. "start" is { folderId, prompt, cwd, additionalDirectories, references, model, effort, mode,
 * clientId }; the same clientId never starts a second session. Returns { sessionId, cwd, title }.
 */
export async function startLibrarySession(start) {
  const answer = await sendChange('POST', addressOf('start'), start, { timeoutMs: START_TIMEOUT_MS, whatFailed: 'Claude could not be started.' });
  if (!answer?.sessionId) throw new Error('The backend did not say which session it started. Look for it in the folder before you try again.');
  return { sessionId: answer.sessionId, cwd: answer.cwd || start.cwd, title: answer.title || null };
}
