import React, { useEffect, useRef, useState } from 'react';
import { StatusLabel } from '../TaskRow';
import useCurrentTime from '../useCurrentTime';
import { describeCache } from '../workTexts';
import { coldTokensOf, describeState, isBusy } from './chatTexts';
import ContinueInTerminal from './ContinueInTerminal';
import Conversation from './Conversation';
import ModePicker from './ModePicker';
import PromptBox from './PromptBox';
import RequestCard from './RequestCard';
import useDraft from './useDraft';
import useRunnerSession from './useRunnerSession';
import './SessionChat.css';

const CONTINUE_PROMPT = 'You were interrupted. Continue where you stopped.';

const ChatHeader = ({ title, details, canMoveToTerminal, onMoveToTerminal, onClose }) => (
  <header className="chat-header">
    <div>
      <h2>{title || 'Session without a title'}</h2>
      <p className="work-small">{details}</p>
    </div>
    <div className="chat-header-actions">
      {canMoveToTerminal && (
        <button type="button" className="work-link" onClick={onMoveToTerminal}>Continue in a terminal</button>
      )}
      <button type="button" className="work-link" onClick={onClose}>Hide this chat</button>
    </div>
  </header>
);

/** What Claude does right now, or what the next prompt costs. */
const StateLine = ({ session, usage, isStopping, onStop }) => {
  const now = useCurrentTime();
  const label = describeState(session);
  const cache = describeCache({ tokens: usage.tokens, cache: { warmUntil: usage.warmUntil } }, now);
  return (
    <div className="chat-state">
      <span role="status">{label && <StatusLabel kind={label.kind}>{label.text}</StatusLabel>}</span>
      {!label && usage.tokens > 0 && <StatusLabel kind={cache.isWarm ? 'warm' : 'cold'}>{cache.text}</StatusLabel>}
      {label && (
        <button type="button" className="work-button" aria-disabled={isStopping} onClick={() => !isStopping && onStop()}>
          {isStopping ? 'Stopping Claude…' : 'Stop Claude'}
        </button>
      )}
    </div>
  );
};

const ColdCacheQuestion = ({ tokens, hasPictures, onSend, onStartNew, onCancel }) => {
  const questionRef = useRef(null);
  // Not on a button: a second press of Enter must not answer the question
  useEffect(() => questionRef.current.focus(), []);
  return (
    <div
      className="chat-note chat-note-cold"
      role="group"
      aria-label="The cache is gone"
      ref={questionRef}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <p>The cache is gone. This prompt sends {tokens.toLocaleString('en-US')} tokens again.</p>
      {onStartNew && hasPictures && <p>A new session gets your text, but not your pictures.</p>}
      <div className="chat-buttons">
        <button type="button" className="work-button chat-main-button" onClick={onSend}>Send anyway</button>
        {onStartNew && (
          <button type="button" className="work-button" onClick={onStartNew}>Start a new session with a summary</button>
        )}
        <button type="button" className="work-button" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
};

const OpenElsewhere = ({ isWorkingHere, isConnected, onReload }) => (
  <div className="chat-note chat-note-cold">
    <p>This session is open in a terminal or VS Code. Type <code>/exit</code> there to continue here.</p>
    {isWorkingHere && (
      <p>Claude still works here on your last prompt. The terminal does not know about this work, so wait there until it is finished.</p>
    )}
    {isConnected
      ? <button type="button" className="work-link" onClick={onReload}>Load the newest messages from there</button>
      : <span className="work-small">The program that runs Claude cannot be reached right now.</span>}
  </div>
);

const InterruptedNote = ({ onContinue }) => (
  <div className="chat-note">
    <p>The last answer was interrupted, because the program that runs Claude ended.</p>
    <button type="button" className="work-button" onClick={onContinue}>Ask Claude to continue its answer</button>
  </div>
);

const ConnectionNote = ({ isLoaded, problem }) => (
  <div className="chat-note" role="status">
    <p>
      {isLoaded
        ? 'The connection to the program that runs Claude is lost. This page connects again by itself.'
        : 'Connecting to the program that runs Claude…'}
    </p>
    {problem && <p className="work-failure">{problem}</p>}
  </div>
);

const LoadingConversation = ({ problem, isConnected, onReload }) => (
  <div className="chat-loading">
    {problem
      ? <p className="work-failure">This session cannot be shown. {problem}</p>
      : <p className="work-muted">{isConnected ? 'Loading the conversation…' : ''}</p>}
    {problem && isConnected && <button type="button" className="work-button" onClick={onReload}>Try again</button>}
  </div>
);

/** Behind the text, so that the user can go on writing a draft. There is no prompt box while a terminal has the session. */
function focusAtEnd(textarea) {
  if (!textarea) return;
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
}

/** Everything below the conversation: what Claude asks, what went wrong, and the box for the next prompt. */
const ChatEnd = ({ chat, connection, actions, draft, usage, onSent, onStartNew }) => {
  const { session, requests, problem, isStopping } = chat;
  const { isConnected } = connection;
  const [coldPrompt, setColdPrompt] = useState(null);
  // Which cache was gone when the user agreed to send everything again. The question comes only once for each.
  const [agreedCache, setAgreedCache] = useState(null);
  const cacheName = String(usage.warmUntil);
  const promptRef = useRef(null);
  const requestRef = useRef(null);

  const requestId = requests[0]?.requestId;
  useEffect(() => {
    // The button that answered the last request is gone, and the keyboard continues with the next one
    if (document.activeElement !== document.body) return;
    if (requestRef.current) requestRef.current.focus({ preventScroll: true });
    else focusAtEnd(promptRef.current);
  }, [requestId]);

  const sendNow = ({ text, pictures, isDraft }) => {
    setColdPrompt(null);
    if (!actions.sendPrompt({ text, images: pictures })) return;
    if (isDraft) draft.clear();
    onSent();
    promptRef.current?.focus();
  };
  const send = prompt => {
    const coldTokens = isBusy(session) || agreedCache === cacheName ? 0 : coldTokensOf(usage);
    if (coldTokens) setColdPrompt({ ...prompt, coldTokens });
    else sendNow(prompt);
  };
  const sendDraft = () => send({ text: draft.text, pictures: draft.pictures, isDraft: true });

  return (
    <div className="chat-end" data-part="prompt">
      <RequestCard requests={requests} isConnected={isConnected} onAnswer={actions.answer} ref={requestRef} />
      <div role="alert">
        {session.state === 'failed' && session.lastError && <p className="chat-note chat-note-bad">{session.lastError}</p>}
        {problem && problem !== session.lastError && (
          <div className="chat-note chat-note-bad">
            <p>{problem}</p>
            <button type="button" className="work-link" onClick={actions.hideProblem}>Hide this message</button>
          </div>
        )}
      </div>
      {session.openElsewhere ? (
        <>
          <OpenElsewhere isWorkingHere={isBusy(session)} isConnected={isConnected} onReload={actions.reload} />
          {isConnected && isBusy(session) && (
            <StateLine session={session} usage={usage} isStopping={isStopping} onStop={actions.stop} />
          )}
        </>
      ) : (
        <>
          {session.state === 'interrupted' && !coldPrompt && (
            <InterruptedNote onContinue={() => send({ text: CONTINUE_PROMPT, pictures: [] })} />
          )}
          {coldPrompt && (
            <ColdCacheQuestion
              tokens={coldPrompt.coldTokens}
              hasPictures={draft.pictures.length > 0}
              onSend={() => {
                setAgreedCache(cacheName);
                sendNow(coldPrompt);
              }}
              onStartNew={onStartNew && (() => onStartNew(draft.text))}
              onCancel={() => {
                setColdPrompt(null);
                promptRef.current?.focus();
              }}
            />
          )}
          {!isConnected && <ConnectionNote isLoaded problem={connection.problem} />}
          {isConnected && !coldPrompt && (
            <StateLine session={session} usage={usage} isStopping={isStopping} onStop={actions.stop} />
          )}
          <PromptBox
            draft={draft}
            state={session.state}
            isLocked={Boolean(coldPrompt)}
            isConnected={isConnected}
            onSend={sendDraft}
            ref={promptRef}
          >
            <ModePicker mode={session.mode} isDisabled={!isConnected} onChange={actions.setMode} />
          </PromptBox>
        </>
      )}
    </div>
  );
};

/** The runner knows the size of a session as soon as Claude answered. Until then the list of sessions tells it. */
const findUsage = (chat, { tokens, cache }) => (
  chat.session?.usage
    ? { tokens: chat.session.usage.tokens, warmUntil: chat.session.usage.cacheWarmUntil }
    : { tokens, warmUntil: cache?.warmUntil }
);

const OpenedSession = ({ session, onClose, onStartNew }) => {
  const { id, cwd, title } = session;
  const { chat, connection, actions, loadOlder } = useRunnerSession({ sessionId: id, cwd });
  const draft = useDraft(id);
  const [sendCount, setSendCount] = useState(0);
  const [isMoving, setIsMoving] = useState(false);

  const putBack = prompt => {
    draft.putBack(prompt);
    actions.forgetPrompt(prompt.clientId);
  };
  // The last one first, because each one is put in front of the text in the box
  const refusedPrompt = chat.prompts.findLast(({ status }) => status === 'refused');
  useEffect(() => {
    if (refusedPrompt) putBack(refusedPrompt);
  });

  const model = chat.session?.model;
  const isFree = chat.isLoaded && connection.isConnected && !chat.session.openElsewhere;

  return (
    <section className="chat" aria-label="Chat with Claude">
      <ChatHeader
        title={title}
        details={`Runs in ${cwd}${model ? `, model ${model}` : ''}`}
        canMoveToTerminal={isFree && !isMoving}
        onMoveToTerminal={() => setIsMoving(true)}
        onClose={onClose}
      />
      {isMoving && (
        <ContinueInTerminal
          sessionId={id}
          cwd={cwd}
          isWorking={isBusy(chat.session)}
          onEnd={actions.endProcess}
          onClose={() => setIsMoving(false)}
        />
      )}
      {chat.isLoaded ? (
        <>
          <Conversation
            chat={chat}
            loadOlder={loadOlder}
            sendCount={sendCount}
            onPutBack={putBack}
            onForget={actions.forgetPrompt}
          />
          <ChatEnd
            chat={chat}
            connection={connection}
            actions={actions}
            draft={draft}
            usage={findUsage(chat, session)}
            onSent={() => setSendCount(count => count + 1)}
            onStartNew={onStartNew}
          />
        </>
      ) : (
        <>
          <LoadingConversation problem={chat.problem} isConnected={connection.isConnected} onReload={actions.reload} />
          {!connection.isConnected && <ConnectionNote isLoaded={false} problem={connection.problem} />}
        </>
      )}
    </section>
  );
};

/**
 * The chat with one Claude session, for the right column of the Desktop page. It fills the height of its parent.
 * "session" is an entry of "sessions" in the answer of /desktops. "onStartNew" opens the form for a new session that
 * gets a summary of the task, and receives the text that the user typed here. Without it the chat does not offer that.
 */
const SessionChat = ({ workspace, session, onClose, onStartNew }) => (
  <OpenedSession
    key={`${workspace} ${session.id} ${session.cwd}`}
    session={session}
    onClose={onClose}
    onStartNew={onStartNew}
  />
);

export default SessionChat;
