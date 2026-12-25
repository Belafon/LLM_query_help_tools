import React from 'react';
import { SessionMark, useSessionNews } from './sessionNews';
import { StatusLabel } from './TaskRow';
import UnlinkSessionDialog from './UnlinkSessionDialog';
import useFocusAfterChat from './useFocusAfterChat';
import { useWork } from './WorkActions';
import { countOf, describeAge, describeCache } from './workTexts';

const CacheLabel = ({ session, now }) => {
  const { isWarm, text, detail } = describeCache(session, now);
  return <StatusLabel kind={isWarm ? 'warm' : 'cold'} title={detail}>{text}</StatusLabel>;
};

// At most two lines. The tooltip has the whole text that the backend keeps.
const LastQuestion = ({ session: { lastQuestion, lastQuestionAt }, now }) => (
  <p className="desk-last-question" title={lastQuestion}>
    <span className="work-muted">You asked {describeAge(lastQuestionAt, now)}:</span> {lastQuestion}
  </p>
);

// While the chat is open, it has its own button to hide it, and this row is marked
const ChatButton = ({ session, isChatOpen, chat }) => {
  const buttonRef = useFocusAfterChat(isChatOpen, !chat.view);
  if (isChatOpen) return null;
  const openChat = event => {
    // The chat takes the keyboard only when nothing else has it
    if (!chat.isInOtherWindow) event.currentTarget.blur();
    chat.openSession(session);
  };
  return <button type="button" className="work-link" ref={buttonRef} onClick={openChat}>Open the chat</button>;
};

const SessionRow = ({ session, taskKey, canUnlink, desktopNumber, now, chat }) => {
  const { openDialog } = useWork();
  const { title, repos = [], folder, lastActivityAt, lastQuestion } = session;
  const { stateOf, markOf } = useSessionNews();
  // Newer than the list of sessions
  const state = stateOf(session.id)?.state;
  const isWorking = state ? state === 'working' : session.isWorking;
  const isChatOpen = session.id === chat.openSessionId;
  // A list without a desktop, such as the review sessions, has no "other" desktop
  const isFromOtherDesktop = desktopNumber != null && session.desktopNumber && session.desktopNumber !== desktopNumber;
  const lastActivity = lastActivityAt && `Last activity ${new Date(lastActivityAt).toLocaleString()}`;

  return (
    <li className="desk-session" data-item={session.id} aria-current={isChatOpen ? 'true' : undefined}>
      <div className="desk-session-title" title={[session.linkedBecause, lastActivity].filter(Boolean).join('\n')}>
        {title || 'Session without a title'} <SessionMark id={session.id} />
      </div>
      {repos.length > 0 && <div className="work-small">{repos.join(', ')}</div>}
      {isFromOtherDesktop && (
        <div className="work-small">Started in the folder {folder}, which belongs to desktop {session.desktopNumber}</div>
      )}
      <div className="desk-labels">
        {session.isJustStarted
          ? <StatusLabel kind="working">Started a moment ago</StatusLabel>
          : <CacheLabel session={session} now={now} />}
        {isWorking && <StatusLabel kind="working">Working now</StatusLabel>}
        {state === 'waiting' && !markOf(session.id) && <StatusLabel kind="you">Still waits for you</StatusLabel>}
      </div>
      {lastQuestion && <LastQuestion session={session} now={now} />}
      <div className="desk-session-end">
        {/* An older backend does not send the folder, and the chat needs it */}
        {session.cwd && <ChatButton session={session} isChatOpen={isChatOpen} chat={chat} />}
        {canUnlink && !session.isJustStarted && (
          <button
            type="button"
            className="work-link desk-unlink"
            onClick={() => openDialog(UnlinkSessionDialog, { taskKey, session })}
          >
            Does not belong to this task
          </button>
        )}
      </div>
    </li>
  );
};

export const SessionList = ({ sessions, olderSessionCount, ...rowProps }) => (
  <>
    <ul className="desk-list">
      {sessions.map(session => (
        <SessionRow key={session.id} session={session} {...rowProps} />
      ))}
    </ul>
    {olderSessionCount > 0 && (
      <p className="desk-note">{countOf(olderSessionCount, 'older session is', 'older sessions are')} not shown.</p>
    )}
  </>
);
