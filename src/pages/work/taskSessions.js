/** The task itself and its subtasks, because each of them can have sessions. */
const partsOf = task => [task, ...(task.split?.subtasks || [])];

export const sessionsOf = task => partsOf(task).flatMap(({ sessions = [] }) => sessions);

/** On My work, a task has only the ids of its sessions. */
export const sessionIdsOf = task => task.sessionIds || sessionsOf(task).map(({ id }) => id);

export const hasSessions = task => (
  partsOf(task).some(({ sessions = [], olderSessionCount }) => sessions.length > 0 || olderSessionCount > 0)
);

/** The subtask that the session belongs to, or undefined when it belongs to the whole task. */
export const findSubtaskOfSession = (task, sessionId) => (
  task.split?.subtasks.find(({ sessions = [] }) => sessions.some(({ id }) => id === sessionId))?.id
);

/** Adds the sessions that the list of the backend does not have yet. */
export function addSessions(task, newSessions) {
  const listedIds = sessionsOf(task).map(({ id }) => id);
  const missing = newSessions.filter(({ id, taskKey }) => taskKey === task.key && !listedIds.includes(id));
  if (!missing.length) return task;

  const addTo = (part, subtaskId) => {
    const added = missing.filter(({ subtask }) => subtask === subtaskId);
    return added.length ? { ...part, sessions: [...added, ...(part.sessions || [])] } : part;
  };
  const { split } = task;
  return {
    ...addTo(task, ''),
    ...(split && { split: { ...split, subtasks: split.subtasks.map(subtask => addTo(subtask, subtask.id)) } }),
  };
}
