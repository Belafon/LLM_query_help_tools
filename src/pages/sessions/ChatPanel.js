import React, { useEffect, useRef } from 'react';
import SessionChat from '../work/chat/SessionChat';
import { SessionNewsProvider } from '../work/sessionNews';
import { chipFromSession, toContextBody } from './contextChips';
import ContextStrip from './ContextStrip';
import NewSessionForm from './NewSessionForm';
import { chatTarget, useContextText, useLibraryPage } from './pageState';

// SessionChat needs a name for the place of the chat; this page belongs to no workspace
const PAGE_NAME = 'sessions';

/**
 * The chat of a session. Chips added to it go once with the next prompt: their text is prepared beforehand, so
 * that sending stays instant, and the chips are removed after sending.
 */
const OpenChat = ({ session }) => {
  const page = useLibraryPage();
  const target = chatTarget(session.id);
  const { chips, choice } = page.promptChips(target);
  // The session got its folder at its start, so only what the user added is sent
  const context = useContextText(toContextBody(null, choice), chips.length > 0);
  const isReady = chips.length === 0 || (!context.isPreparing && !context.problem && context.answer);
  const promptContext = {
    strip: (
      <ContextStrip
        target={target}
        label="Add to your next prompt"
        emptyText="Drag sessions or folders here to give them to Claude with your next prompt."
        context={chips.length ? context : null}
        isNeededToSend
        dialogTitle="Add to your next prompt"
      />
    ),
    text: isReady ? (chips.length ? context.answer.text || '' : '') : null,
    onSent: () => page.choices.clear(target),
  };
  // Reading a chat here removes its mark on My work too. Always the same elements: a session that gets its task
  // while its chat is open must not lose the chat.
  return (
    <SessionNewsProvider workspace={session.linkedTask?.workspace || null}>
      <SessionChat
        workspace={PAGE_NAME}
        session={{ id: session.id, cwd: session.cwd, title: session.title }}
        onClose={page.address.hideChat}
        onStartNew={question => page.startNewFrom(session, question, [chipFromSession(session)])}
        promptContext={promptContext}
      />
    </SessionNewsProvider>
  );
};

const UnknownSession = () => {
  const { address } = useLibraryPage();
  return (
    <div className="lib-message-box">
      <p>This session is not in the library. A session that was started a moment ago appears within a minute.</p>
      <button type="button" className="work-link" onClick={address.hideChat}>Hide this message</button>
    </div>
  );
};

/** The right column: the chat of a session, or the form for a new session. "view.kind" is "session", "unknown" or "new". */
const ChatPanel = ({ view }) => {
  const columnRef = useRef(null);
  const isNew = view.kind === 'new';

  // The button that opened the form is gone. A chat takes the keyboard itself.
  useEffect(() => {
    if (isNew && document.activeElement === document.body) columnRef.current.focus({ preventScroll: true });
  }, [isNew]);

  return (
    <div
      className="lib-chat"
      ref={columnRef}
      tabIndex={-1}
      data-part={isNew ? 'newSession' : 'chat'}
      role="region"
      aria-label={isNew ? 'New Claude session' : 'Claude chat'}
    >
      {view.kind === 'session' && <OpenChat key={view.session.id} session={view.session} />}
      {view.kind === 'unknown' && <UnknownSession />}
      {isNew && <NewSessionForm key={view.folderId || 'none'} folderId={view.folderId} />}
    </div>
  );
};

export default ChatPanel;
