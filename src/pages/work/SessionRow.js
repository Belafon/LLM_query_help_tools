import React, { useId, useState } from 'react';
import { StatusLabel } from './TaskRow';
import UnlinkSessionDialog from './UnlinkSessionDialog';
import useFocusAfterChat from './useFocusAfterChat';
import { useWork } from './WorkActions';
import { countOf, describeAge, describeCache } from './workTexts';

const CacheLabel = ({ session, now }) => {
  const { isWarm, text } = describeCache(session, now);
  return <StatusLabel kind={isWarm ? 'warm' : 'cold'}>{text}</StatusLabel>;
};

const LastAnswer = ({ session: { lastAnswer, linkedBecause }, id }) => (
  <div id={id} className="desk-last-answer">
    <p className="desk-answer-text">{lastAnswer}</p>
    {lastAnswer.endsWith('…') && <p className="work-small">Only the beginning of the answer is shown.</p>}
    {linkedBecause && <p className="work-small">Why this session is listed here: {linkedBecause}</p>}
  </div>
);

const ChatButton = ({ session, isChatOpen, chat }) => {
  const buttonRef = useFocusAfterChat(isChatOpen, !chat.view);
  const openChat = event => {
    // The chat takes the keyboard only when nothing else has it
    if (!chat.isInOtherWindow) event.currentTarget.blur();
    chat.openSession(session);
  };
  return (
    <button type="button" className="work-link" ref={buttonRef} onClick={isChatOpen ? chat.hide : openChat}>
      {isChatOpen ? 'Hide the chat' : 'Open the chat'}
    </button>
  );
};

const SessionRow = ({ session, taskKey, canUnlink, desktopNumber, now, chat }) => {
  const { openDialog } = useWork();
  const [isAnswerShown, setIsAnswerShown] = useState(false);
  const answerId = useId();
  const { title, repos = [], folder, isOpen, isWorking, lastActivityAt, lastAnswer } = session;
  const isChatOpen = session.id === chat.openSessionId;
  const isFromOtherDesktop = session.desktopNumber && session.desktopNumber !== desktopNumber;

  return (
    <li className="desk-session" data-item={session.id} aria-current={isChatOpen ? 'true' : undefined}>
      <div className="desk-session-title" title={session.linkedBecause}>{title || 'Session without a title'}</div>
      {repos.length > 0 && <div className="work-small">Works in {repos.join(', ')}</div>}
      {isFromOtherDesktop && (
        <div className="work-small">Started in the folder {folder}, which belongs to desktop {session.desktopNumber}</div>
      )}
      <div className="desk-labels">
        {session.isJustStarted
          ? <StatusLabel kind="working">Started a moment ago</StatusLabel>
          : <CacheLabel session={session} now={now} />}
        {isWorking && <StatusLabel kind="working">Working now</StatusLabel>}
        {isOpen && <StatusLabel kind="open">Open in a terminal or VS Code</StatusLabel>}
      </div>
      <div className="desk-session-end">
        {/* An older backend does not send the folder, and the chat needs it */}
        {session.cwd && <ChatButton session={session} isChatOpen={isChatOpen} chat={chat} />}
        <span className="work-small" title={lastActivityAt && new Date(lastActivityAt).toLocaleString()}>
          Last activity {describeAge(lastActivityAt, now)}
        </span>
        {lastAnswer && (
          <button
            type="button"
            className="work-link"
            aria-expanded={isAnswerShown}
            aria-controls={isAnswerShown ? answerId : undefined}
            onClick={() => setIsAnswerShown(!isAnswerShown)}
          >
            {isAnswerShown ? 'Hide the last answer' : 'Show the last answer'}
          </button>
        )}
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
      {isAnswerShown && lastAnswer && <LastAnswer session={session} id={answerId} />}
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
