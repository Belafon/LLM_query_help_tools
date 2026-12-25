import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { readOpenSession, saveOpenSession } from './chat/chatStorage';
import { hasSessions, sessionsOf } from './taskSessions';

// "session" in the address is the id of a session or one of these words.
export const NEW_SESSION = 'new';
const HIDDEN = 'none';

const newestSessionOf = task => sessionsOf(task).reduce(
  (newest, session) => (!newest || Date.parse(session.lastActivityAt) > Date.parse(newest.lastActivityAt) ? session : newest),
  null,
);

/**
 * What the chat column shows for the selected task. It is in the address, so it survives a reload.
 * "view.kind" is "session", "unknownSession", "newSession" (the user asked for it) or "offer" (the task has no
 * session yet). Without "view" the column is hidden. "task" can be null. "isElsewhere" tells that the address names
 * another task than the shown one, and then its session is not for this task.
 * An address without a session shows the newest session of the task. "none" hides the column.
 */
export default function useOpenChat(task, isElsewhere) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: startPreset } = useLocation();
  // The list of sessions can lose a session, for example an older one. Its chat must stay open.
  const [remembered, setRemembered] = useState(readOpenSession);

  const sessionInAddress = searchParams.get('session');
  const wanted = task && !isElsewhere ? sessionInAddress : null;
  const listed = wanted && sessionsOf(task).find(({ id }) => id === wanted);
  const known = wanted && remembered?.id === wanted && remembered.taskKey === task.key ? remembered : null;
  // The folder stays as it was at the start, because another spelling of it would open the chat again.
  const session = listed && known ? { ...listed, cwd: known.cwd } : listed || known;

  const remember = ({ id, cwd, title }) => {
    const opened = { id, cwd, title, taskKey: task.key };
    setRemembered(opened);
    saveOpenSession(opened);
  };
  useEffect(() => {
    if (listed && !known) remember(listed);
  });

  const show = (sessionInAddress, options) => (
    setSearchParams({ task: task.key, ...(sessionInAddress && { session: sessionInAddress }) }, options)
  );

  const findView = () => {
    if (!task || wanted === HIDDEN) return null;
    if (wanted === NEW_SESSION) return { kind: 'newSession', preset: startPreset || {} };
    if (wanted) return session ? { kind: 'session', session } : { kind: 'unknownSession' };
    if (isElsewhere) return null;
    // An older backend does not send the folder, and the chat needs it
    const newest = newestSessionOf(task);
    if (newest?.cwd) return { kind: 'session', session: newest };
    return hasSessions(task) ? null : { kind: 'offer', preset: {} };
  };
  const view = findView();

  return {
    view,
    openSessionId: view?.kind === 'session' ? view.session.id : undefined,
    openSession: ({ id }) => show(id),
    /** "preset" is { choice, subtask, question }: what the form contains at the beginning. */
    openNewSession: preset => show(NEW_SESSION, { state: preset }),
    /** An offer disappears when the task gets a session. From now on the form stays until the user closes it. */
    keepOffer: () => {
      if (!wanted) show(NEW_SESSION, { replace: true });
    },
    showStarted: started => {
      remember(started);
      show(started.id, { replace: true });
    },
    hide: () => show(HIDDEN),
    /** The value for the address of another task: the chat stays open when its session belongs to that task, too. */
    sessionFor: otherTask => {
      const isSameTask = otherTask.key === task?.key;
      return isSameTask || (session && sessionsOf(otherTask).some(({ id }) => id === session.id)) ? wanted : null;
    },
    sessionInAddress,
  };
}
