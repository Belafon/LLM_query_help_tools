import React, { useId, useState } from 'react';
import useCurrentTime from '../useCurrentTime';
import { countOf } from '../workTexts';
import { describeBackgroundTask } from './chatTexts';

const MAX_DEPTH = 4;

/** Each task right after the one that started it, for example an agent of an agent. */
function inTreeOrder(tasks) {
  const ids = new Set(tasks.map(task => task.id));
  const parentOf = task => (ids.has(task.parentId) ? task.parentId : null);
  const walk = (parentId, depth) => tasks
    .filter(task => parentOf(task) === parentId)
    .flatMap(task => [{ task, depth }, ...(depth < MAX_DEPTH ? walk(task.id, depth + 1) : [])]);
  return walk(null, 0);
}

/** The agents, commands and monitors that run in the background of the session, while Claude goes on or waits. */
const BackgroundTasks = ({ tasks }) => {
  const now = useCurrentTime();
  const [isOpen, setIsOpen] = useState(true);
  const listId = useId();
  if (!tasks?.length) return null;
  return (
    <section className="chat-background" aria-label="Running in the background">
      <button
        type="button"
        className="chat-tool-line"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="chat-tool-running">{countOf(tasks.length, 'task runs', 'tasks run')} in the background</span>
      </button>
      {isOpen && (
        <ul id={listId}>
          {inTreeOrder(tasks).map(({ task, depth }) => {
            const { label, title, details } = describeBackgroundTask(task, now);
            return (
              <li key={task.id} style={{ marginLeft: depth * 16 }}>
                <span className="chat-tool-label">{label}</span>
                <span className="chat-background-title" title={task.description}>{title}</span>
                <span className="work-small">{details}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

export default BackgroundTasks;
