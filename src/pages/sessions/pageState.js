import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { addChips, NO_CHOICE, putBackBaseChips, removeChip } from './contextChips';
import { fetchContext, undoChange } from './sessionsApi';

/** Everything that the parts of the Sessions page share, see SessionsPage.js. */
export const LibraryContext = createContext(null);
export const useLibraryPage = () => useContext(LibraryContext);

// The browser can refuse to store anything, for example when its storage is full. The page works without it.
function read(storage, name, fallback) {
  try {
    return JSON.parse(storage.getItem(name)) ?? fallback;
  } catch {
    return fallback;
  }
}

function write(storage, name, value) {
  try {
    storage.setItem(name, JSON.stringify(value));
  } catch {}
}

// ---------- A text that survives a reload of this tab ----------

export const readTabText = name => read(sessionStorage, name, '');

export function useTabText(name) {
  const [text, setText] = useState(() => readTabText(name));
  const set = useCallback(value => {
    setText(value);
    write(sessionStorage, name, value);
  }, [name]);
  return [text, set];
}

export const writeTabText = (name, value) => write(sessionStorage, name, value);

// ---------- Folded and unfolded folders of the tree, per browser ----------

const OPEN_FOLDERS = 'sessions.openFolders';

export function useFoldState() {
  const [openIds, setOpenIds] = useState(() => new Set(read(localStorage, OPEN_FOLDERS, [])));
  const save = next => {
    write(localStorage, OPEN_FOLDERS, [...next]);
    return next;
  };
  return {
    isOpen: id => openIds.has(id),
    toggle: useCallback(id => setOpenIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return save(next);
    }), []),
    /** Unfolds the folders above an opened one, so that the tree shows where it is. */
    openAll: useCallback(ids => setOpenIds(current => {
      if (ids.every(id => current.has(id))) return current;
      return save(new Set([...current, ...ids]));
    }), []),
  };
}

// ---------- One stored on/off setting ----------

export function useStoredFlag(name) {
  const [isOn, setIsOn] = useState(() => read(localStorage, name, false) === true);
  const set = useCallback(value => {
    setIsOn(value);
    write(localStorage, name, value);
  }, [name]);
  return [isOn, set];
}

// ---------- The chips above a prompt: of the form for a new session, or of an open chat ----------

const PROMPT_CHIPS = 'sessions.promptChips';

/** "target" is "new:<folderId>" or "chat:<sessionId>". Survives a reload of this tab. */
export function usePromptChoices() {
  const [choices, setChoices] = useState(() => read(sessionStorage, PROMPT_CHIPS, {}));
  const update = useCallback((target, change) => setChoices(current => {
    const next = { ...current, [target]: change(current[target] || NO_CHOICE) };
    write(sessionStorage, PROMPT_CHIPS, next);
    return next;
  }), []);
  return {
    choiceOf: target => choices[target] || NO_CHOICE,
    add: useCallback((target, chips, base) => update(target, choice => addChips(choice, chips, base)), [update]),
    remove: useCallback((target, key) => update(target, choice => removeChip(choice, key)), [update]),
    clear: useCallback(target => update(target, () => NO_CHOICE), [update]),
    putBack: useCallback(target => update(target, putBackBaseChips), [update]),
    /** The work folder that the user chose in the form for a new session, or null for the suggested one. */
    setCwd: useCallback((target, cwd) => update(target, choice => ({ ...choice, cwd })), [update]),
  };
}

export const newSessionTarget = folderId => `new:${folderId || 'none'}`;
export const chatTarget = sessionId => `chat:${sessionId}`;

// ---------- The text that Claude gets for the chips ----------

const ASK_AFTER_MS = 250;

/**
 * Asks POST /context for "body" whenever it changes. "answer" is { text, cwd, cwdSource, cwdSourceText,
 * additionalDirectories, grants, refused }, and "answerBody" is the body that it answers. While the text for a
 * changed body is prepared, and after a failure, "answer" is still the one before. "isCurrent" says that "answer"
 * belongs to the current body.
 */
export function useContextText(body, isNeeded = true) {
  const key = isNeeded ? JSON.stringify(body) : '';
  const [state, setState] = useState({ answer: null, answerBody: null, answerKey: '', problem: '', isPreparing: isNeeded });
  const [tryCount, setTryCount] = useState(0);

  useEffect(() => {
    if (!key) {
      setState({ answer: null, answerBody: null, answerKey: '', problem: '', isPreparing: false });
      return undefined;
    }
    let isOutdated = false;
    setState(current => ({ ...current, problem: '', isPreparing: true }));
    const timer = setTimeout(async () => {
      try {
        const sent = JSON.parse(key);
        const answer = await fetchContext(sent);
        if (!isOutdated) setState({ answer, answerBody: sent, answerKey: key, problem: '', isPreparing: false });
      } catch (error) {
        if (!isOutdated) setState(current => ({ ...current, problem: error.message, isPreparing: false }));
      }
    }, ASK_AFTER_MS);
    return () => {
      isOutdated = true;
      clearTimeout(timer);
    };
  }, [key, tryCount]);

  const isCurrent = Boolean(key) && state.answerKey === key && !state.problem && !state.isPreparing;
  return { ...state, isCurrent, tryAgain: () => setTryCount(count => count + 1) };
}

// ---------- Sessions that were started a moment ago ----------

const STARTED = 'sessions.started';
const STARTED_KEPT = 20;

/** The library lists a new session only after its transcript exists, but its chat must open at once. */
export function rememberStarted(session) {
  const others = read(sessionStorage, STARTED, []).filter(({ id }) => id !== session.id);
  write(sessionStorage, STARTED, [session, ...others].slice(0, STARTED_KEPT));
}

export const findStarted = id => read(sessionStorage, STARTED, []).find(session => session.id === id) || null;

// ---------- Notices with Undo ----------

const NOTICE_MS = 8 * 1000;
const UNDOS_KEPT = 50;
let noticeCount = 0;

// After a 409 the backend has newer data than the older changes too. Undoing them out of order could make loops.
const OLDER_LOST = 'Older changes cannot be undone either.';

/**
 * The small notice at the bottom left, and the changes that can be undone, the newest last. A notice is
 * { id, text, isBad, isSticky, actions: [{ label, run }] }. "remember" shows a change with its Undo button;
 * Ctrl+Z undoes the newest change also after its notice is gone. Only the newest change can be undone, and it
 * leaves the list only after the backend took it back.
 */
export function useNotices(reload) {
  const [notice, setNotice] = useState(null);
  const undos = useRef([]);
  const isUndoing = useRef(false);

  const show = useCallback(shown => setNotice({ id: noticeCount += 1, ...shown }), []);
  const hide = useCallback(() => setNotice(null), []);

  const undo = useCallback(async entry => {
    // A second Ctrl+Z while the first one runs would send the same change again
    if (isUndoing.current) return;
    if (undos.current.at(-1) !== entry) {
      show({ text: undos.current.includes(entry) ? 'Undo the newer changes first.' : 'This change can no longer be undone.', isBad: true });
      return;
    }
    isUndoing.current = true;
    show({ text: 'Undoing…' });
    try {
      await undoChange(entry.undo);
      undos.current = undos.current.filter(other => other !== entry);
      show({ text: `Undone: ${entry.text}` });
    } catch (error) {
      if (error.isConflict) {
        undos.current = [];
        show({ text: `${error.message} ${OLDER_LOST}`, isBad: true });
      } else {
        show({ text: error.message, isBad: true });
      }
    }
    isUndoing.current = false;
    reload();
  }, [reload, show]);

  const remember = useCallback((text, undoToken, actions = []) => {
    if (!undoToken) {
      show({ text, actions });
      return;
    }
    const entry = { text, undo: undoToken };
    undos.current = [...undos.current.slice(1 - UNDOS_KEPT), entry];
    show({ text, actions: [{ label: 'Undo', run: () => undo(entry) }, ...actions] });
  }, [show, undo]);

  const undoNewest = useCallback(() => {
    if (isUndoing.current) return;
    const newest = undos.current.at(-1);
    if (newest) undo(newest);
    else show({ text: 'There is nothing to undo.' });
  }, [show, undo]);

  return { notice, show, hide, remember, undoNewest, hideAfterMs: NOTICE_MS };
}

// ---------- Focus that waits for its element ----------

const FOCUS_WAIT_MS = 4000;

/**
 * Puts the focus on an element that appears only after the next load, for example a new folder. Returns
 * "requestFocus(selector)". The request is dropped when the user clicks somewhere or after a few seconds.
 */
export function useFocusRequest() {
  const wanted = useRef(null);

  useEffect(() => {
    const request = wanted.current;
    if (!request) return;
    const element = document.querySelector(request.selector);
    if (element) {
      wanted.current = null;
      element.focus({ preventScroll: false, focusVisible: true });
      element.scrollIntoView?.({ block: 'nearest' });
    } else if (Date.now() > request.until) wanted.current = null;
  });

  useEffect(() => {
    const forget = () => { wanted.current = null; };
    window.addEventListener('pointerdown', forget, true);
    return () => window.removeEventListener('pointerdown', forget, true);
  }, []);

  return useCallback(selector => {
    const element = document.querySelector(selector);
    if (element) element.focus({ focusVisible: true });
    else wanted.current = { selector, until: Date.now() + FOCUS_WAIT_MS };
  }, []);
}
