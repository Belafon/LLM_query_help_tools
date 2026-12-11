import React, { useEffect, useRef } from 'react';
import SessionChat from './chat/SessionChat';
import StartSession from './StartSession';
import { findSubtaskOfSession } from './taskSessions';
import { useWork } from './WorkActions';
import { describeKey } from './workTexts';

const UnknownSession = ({ taskKey, onHide }) => (
  <div className="desk-message">
    <p>This session is not in the list of task {describeKey(taskKey)}. If it was started a moment ago, it appears here within a minute.</p>
    <button type="button" className="work-link" onClick={onHide}>Hide this message</button>
  </div>
);

/** The right column of the Desktop page: the chat of one session, or the form that starts a new one. */
const ChatColumn = ({ task, chat, onStarted }) => {
  const { workspace } = useWork();
  const { view } = chat;
  const columnRef = useRef(null);
  const isOffer = view.kind === 'offer';
  const isNewSession = view.kind === 'newSession';

  // The button that opened the form is gone. A chat takes the keyboard itself.
  useEffect(() => {
    if (isNewSession && document.activeElement === document.body) columnRef.current.focus({ preventScroll: true });
  }, [isNewSession]);

  return (
    <div
      className={`desk-chat ${isOffer ? 'desk-chat-offer' : ''}`}
      ref={columnRef}
      tabIndex={-1}
      data-part={isOffer || isNewSession ? 'newSession' : 'chat'}
      role="region"
      aria-label={`Claude chat for task ${describeKey(task.key)}`}
    >
      <div className="desk-chat-back">
        <button type="button" className="work-link" onClick={chat.hide}>Back to task {describeKey(task.key)}</button>
      </div>
      {view.kind === 'session' && (
        <SessionChat
          workspace={workspace}
          session={view.session}
          onClose={chat.hide}
          onStartNew={question => chat.openNewSession({
            choice: 'continue',
            subtask: findSubtaskOfSession(task, view.session.id),
            question,
          })}
        />
      )}
      {view.kind === 'unknownSession' && <UnknownSession taskKey={task.key} onHide={chat.hide} />}
      {(isOffer || isNewSession) && (
        <StartSession
          key={task.key}
          task={task}
          preset={view.preset}
          onTouch={chat.keepOffer}
          onStarted={onStarted}
          onShowStarted={chat.showStarted}
          onHide={chat.hide}
        />
      )}
    </div>
  );
};

export default ChatColumn;
