import React from 'react';
import ChatColumn from './ChatColumn';
import { SessionList } from './SessionRow';
import { NewSessionButton } from './TaskDetail';
import { NamedTitle } from './TaskRow';
import { sessionsOf } from './taskSessions';
import { describeKey } from './workTexts';

const SessionChoice = ({ task, desktopNumber, now, chat }) => {
  const sessions = sessionsOf(task);
  return (
    <section className="desk-detail" data-part="sessions">
      <div className="desk-section-head">
        <h2>{sessions.length > 0 ? 'No chat is open. Open one of these Claude sessions, or start a new one' : 'No Claude session for this task yet'}</h2>
        <NewSessionButton chat={chat} />
      </div>
      <SessionList
        sessions={sessions}
        olderSessionCount={task.olderSessionCount}
        taskKey={task.key}
        desktopNumber={desktopNumber}
        now={now}
        chat={chat}
      />
    </section>
  );
};

/** The window next to the tasks: the chat of the selected task, or what can be opened there. "task" can be missing. */
const ChatWindow = ({ task, desktopNumber, now, chat, onStarted }) => {
  if (!task) return <p className="desk-message">No task is active on desktop {desktopNumber}, so there is no chat.</p>;
  return (
    <div className="desk-chat-window">
      <p className="desk-chat-task">
        <span className="work-muted">Selected task: {describeKey(task.key)}</span>{' '}
        <NamedTitle repo={task.onlyRepo} title={task.title} />
      </p>
      {chat.view
        ? <ChatColumn task={task} chat={chat} onStarted={onStarted} />
        : <SessionChoice task={task} desktopNumber={desktopNumber} now={now} chat={chat} />}
    </div>
  );
};

export default ChatWindow;
