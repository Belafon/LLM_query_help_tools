import { useEffect, useState } from 'react';
import { listenToStartedSessions, readStartedSessions, saveStartedSessions } from './chat/chatStorage';
import { addSessions } from './taskSessions';

const SHOWN_FOR_MS = 3 * 60 * 1000;

/**
 * The backend lists a new session about a minute after its start. Until then this page adds it to its task, so that
 * the user finds it again and does not start a second one.
 */
export default function useStartedSessions(desktops, now) {
  const [started, setStarted] = useState(readStartedSessions);
  useEffect(() => listenToStartedSessions(() => setStarted(readStartedSessions())), []);
  const newSessions = started.filter(({ lastActivityAt }) => now - Date.parse(lastActivityAt) < SHOWN_FOR_MS);

  /** "session" is { id, cwd, title, taskKey, subtask }. "subtask" is empty for the whole task. */
  const addStarted = session => {
    const others = newSessions.filter(({ id }) => id !== session.id);
    const added = [{ ...session, isJustStarted: true, lastActivityAt: new Date().toISOString() }, ...others];
    setStarted(added);
    saveStartedSessions(added);
  };
  return {
    desktops: desktops.map(desktop => ({ ...desktop, tasks: desktop.tasks.map(task => addSessions(task, newSessions)) })),
    addStarted,
  };
}
