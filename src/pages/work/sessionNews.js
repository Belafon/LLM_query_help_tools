import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchSessionStates } from './workApi';
import { countOf, describeAge } from './workTexts';

const ASK_EVERY_MS = 10 * 1000;
// The backend sends no older sessions
const REMEMBERED_FOR_MS = 14 * 24 * 60 * 60 * 1000;

// The states that get a mark, the most urgent first
const MARKS = {
  waiting: { chat: 'Chat waits for you', chats: 'chats wait for you', session: 'Waits for you' },
  stopped: { chat: 'Chat stopped', chats: 'chats stopped', session: 'Stopped by a problem' },
  finished: { chat: 'Chat finished', chats: 'chats finished', session: 'Finished' },
};

const isPageVisible = () => document.visibilityState === 'visible';
const timeOf = value => Date.parse(value || '') || 0;

// { since, seen: { [session id]: time of its last message when the user saw it } }. All windows share it.
const storageKey = workspace => `work.seenSessions.${workspace}`;

function readSeen(key) {
  try {
    const { since, seen } = JSON.parse(localStorage.getItem(key));
    return since && seen ? { since, seen } : null;
  } catch {
    return null;
  }
}

function writeSeen(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

/** What happened before the first use counts as seen, so that the page does not start with every session marked. */
function readOrStartSeen(key) {
  const saved = readSeen(key);
  if (saved) return saved;
  const first = { since: new Date().toISOString(), seen: {} };
  writeSeen(key, first);
  return first;
}

export const isUnseen = (state, { since, seen }, id) => (
  Boolean(state && MARKS[state.state]) && timeOf(state.at) > Math.max(timeOf(since), timeOf(seen[id]))
);

const SessionNewsContext = createContext({ stateOf: () => null, markOf: () => null, markSeen: () => {} });

export const useSessionNews = () => useContext(SessionNewsContext);

const NO_STATES = {};

/** The states of the sessions of "workspace"; none without a workspace. */
function useSessionStates(workspace) {
  const [answer, setAnswer] = useState({ workspace, states: NO_STATES });
  useEffect(() => {
    if (!workspace) return undefined;
    let isCancelled = false;
    let isAsking = false;
    const ask = async () => {
      if (isAsking || !isPageVisible()) return;
      isAsking = true;
      try {
        const states = await fetchSessionStates(workspace);
        // The user does not look at a chat that is open in a hidden window. Its news must wait until it is visible.
        if (!isCancelled && isPageVisible()) {
          setAnswer(current => (
            current.workspace === workspace && JSON.stringify(current.states) === JSON.stringify(states) ? current : { workspace, states }
          ));
        }
      } catch {
        // The page itself says when the backend is away. The marks stay as they are.
      }
      isAsking = false;
    };
    ask();
    const interval = setInterval(ask, ASK_EVERY_MS);
    document.addEventListener('visibilitychange', ask);
    return () => {
      isCancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [workspace]);
  // The states of another workspace are not shown while the first answer for this one is on its way
  return answer.workspace === workspace ? answer.states : NO_STATES;
}

const readSeenOf = key => (key ? readOrStartSeen(key) : null);

/**
 * Tells its page which chats finished or wait for the user since the user last opened them. Without a "workspace"
 * it asks nothing and marks nothing, so that a page can keep the same elements when a workspace comes later.
 */
export const SessionNewsProvider = ({ workspace, children }) => {
  const key = workspace ? storageKey(workspace) : null;
  const states = useSessionStates(workspace);
  const [seen, setSeen] = useState(() => readSeenOf(key));
  const [seenKey, setSeenKey] = useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setSeen(readSeenOf(key));
  }

  useEffect(() => {
    if (!key) return undefined;
    const onStorage = event => {
      if (event.key === key) setSeen(readOrStartSeen(key));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  const markSeen = useCallback(id => {
    if (!key) return;
    // Another window may have written in the meantime
    const current = readOrStartSeen(key);
    if (!isUnseen(states[id], current, id)) return;
    const isRecent = ([, at]) => Date.now() - timeOf(at) < REMEMBERED_FOR_MS;
    const next = { ...current, seen: { ...Object.fromEntries(Object.entries(current.seen).filter(isRecent)), [id]: states[id].at } };
    writeSeen(key, next);
    setSeen(next);
  }, [key, states]);

  const news = useMemo(() => ({
    /** { state, at, title }, or null for an old session and before the first answer */
    stateOf: id => states[id] || null,
    markOf: id => (seen && isUnseen(states[id], seen, id) ? states[id] : null),
    markSeen,
  }), [states, seen, markSeen]);
  return <SessionNewsContext.Provider value={news}>{children}</SessionNewsContext.Provider>;
};

/** For an open chat: removes its mark, also when Claude finishes while it is open. */
export function useMarkSessionSeen(id) {
  const { markOf, markSeen } = useSessionNews();
  const isMarked = Boolean(markOf(id));
  useEffect(() => {
    if (isMarked) markSeen(id);
  }, [isMarked, id, markSeen]);
}

/** The marked session that a click on a task opens: the most urgent one. */
export function findMarkedSession(sessionIds, markOf) {
  const order = Object.keys(MARKS);
  return sessionIds.filter(markOf).sort((a, b) => order.indexOf(markOf(a).state) - order.indexOf(markOf(b).state))[0] || null;
}

/** The marks of a task: one for each state. With "pathTo", a mark is a link that opens the chat. */
export const ChatMarks = ({ sessionIds, pathTo }) => {
  const { markOf } = useSessionNews();
  return Object.entries(MARKS).map(([state, texts]) => {
    const ids = sessionIds.filter(id => markOf(id)?.state === state);
    if (!ids.length) return null;
    const text = ids.length === 1 ? texts.chat : countOf(ids.length, texts.chats, texts.chats);
    const title = ids.map(id => `${markOf(id).title || 'Session without a title'}, ${describeAge(markOf(id).at, Date.now())}`).join('\n');
    const className = `work-chat-mark work-chat-mark-${state}`;
    return pathTo
      ? <Link key={state} className={className} to={pathTo(ids[0])} title={`Open the chat: ${title}`}>{text}</Link>
      : <span key={state} className={className} title={title}>{text}</span>;
  });
};

/** The mark of one session. A click removes it, for a chat that the user has read in a terminal. */
export const SessionMark = ({ id }) => {
  const { markOf, markSeen } = useSessionNews();
  const mark = markOf(id);
  if (!mark) return null;
  const text = MARKS[mark.state].session;
  return (
    <button
      type="button"
      className={`work-chat-mark work-chat-mark-${mark.state}`}
      title={`${text}, ${describeAge(mark.at, Date.now())}. Click to remove this mark. Opening the chat removes it too.`}
      aria-label={`${text}. Remove this mark`}
      onClick={() => markSeen(id)}
    >
      {text} <span aria-hidden="true">×</span>
    </button>
  );
};
