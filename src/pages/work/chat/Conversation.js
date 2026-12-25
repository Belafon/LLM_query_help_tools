import React, { useEffect, useState } from 'react';
import { scrollSmoothly } from '../shortcuts/smoothScroll';
import { isTextField } from '../shortcuts/textField';
import Message from './Message';
import useStickToEnd from './useStickToEnd';

const ARROW_STEPS = { ArrowDown: 1, ArrowUp: -1 };
const ARROW_STEP_PX = 60;

const OlderMessages = ({ hasOlder, loadOlder }) => {
  const [isLoading, setIsLoading] = useState(false);
  const [problem, setProblem] = useState('');

  const load = async () => {
    setIsLoading(true);
    setProblem('');
    try {
      await loadOlder();
    } catch {
      setProblem('The older messages could not be loaded. Try again in a moment.');
    }
    setIsLoading(false);
  };

  return (
    <div className="chat-older">
      {hasOlder ? (
        <button type="button" className="work-link" aria-disabled={isLoading} onClick={() => !isLoading && load()}>
          {isLoading ? 'Loading older messages…' : 'Show older messages'}
        </button>
      ) : (
        <span className="work-small">The session starts here</span>
      )}
      <div role="alert">{problem && <span className="work-failure">{problem}</span>}</div>
    </div>
  );
};

const UnconfirmedPrompt = ({ prompt, onPutBack, onForget }) => (
  <div className="chat-unconfirmed">
    <p><strong>Claude may not have received this prompt.</strong> Look for an answer above before you send it again.</p>
    <p className="chat-prompt-text">{prompt.text}</p>
    <div className="chat-buttons">
      <button type="button" className="work-button" onClick={() => onPutBack(prompt)}>Put it back into the prompt box</button>
      <button type="button" className="work-button" onClick={() => onForget(prompt.clientId)}>Remove it from here</button>
    </div>
  </div>
);

const toMessage = ({ clientId, text, images, at }) => ({
  id: clientId,
  role: 'user',
  at,
  parts: [...images.map(() => ({ type: 'text', text: '[Image]' })), { type: 'text', text }],
});

const isPrompt = message => message.role === 'user';

/** The newest prompts are the ones that still wait, because Claude reads them in their order. */
function findWaitingIds(messages, queued) {
  return new Set(queued ? messages.filter(isPrompt).slice(-queued).map(message => message.id) : []);
}

/**
 * The first message of Claude's newest answer: the one right after the last prompt. Null while Claude has not
 * answered the last prompt yet. Without a prompt among the loaded messages, the answer started before them.
 */
function findNewestAnswerId(messages) {
  const lastPrompt = messages.findLastIndex(isPrompt);
  return messages[lastPrompt + 1]?.id ?? null;
}

/** "sendCount" changes when the user sends something, and then the end of the conversation comes into view. */
const Conversation = ({ chat, loadOlder, sendCount, onPutBack, onForget }) => {
  const { messages, prompts, hasOlder, session, requests } = chat;
  const newestAnswerId = findNewestAnswerId(messages);
  const { logRef, contentRef, onScroll, hasNewBelow, scrollToEnd } = useStickToEnd({
    newest: messages.at(-1),
    oldestId: messages[0]?.id,
    startId: newestAnswerId,
  });
  const waitingIds = findWaitingIds(messages, session?.queued);
  const findWaitingTool = ({ parts }) => parts.find(part => requests.some(request => part?.toolUseId && request.toolUseId === part.toolUseId));

  useEffect(() => {
    if (sendCount) scrollToEnd();
  }, [sendCount, scrollToEnd]);

  // Smoother than the browser's own steps, and the same in every browser
  const onKeyDown = event => {
    const step = ARROW_STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    if (isTextField(event.target) || event.target.closest('select, [data-menu]')) return;
    event.preventDefault();
    scrollSmoothly(logRef.current, step * ARROW_STEP_PX);
  };

  return (
    <div className="chat-log-frame">
      <div
        className="chat-log"
        ref={logRef}
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        role="region"
        aria-label="Conversation with Claude"
        tabIndex={0}
        data-starts-at-end=""
        data-scrolls=""
      >
        <div className="chat-log-content" ref={contentRef}>
          <OlderMessages hasOlder={hasOlder} loadOlder={loadOlder} />
          {messages.map(message => (
            <div
              key={message.id}
              className="chat-item"
              data-message-id={message.id}
              data-part-start={message.id === newestAnswerId ? '' : undefined}
            >
              <Message
                message={message}
                note={waitingIds.has(message.id) ? 'Waits. Claude reads it after its current step' : undefined}
                waitingToolId={requests.length ? findWaitingTool(message)?.toolUseId : undefined}
              />
            </div>
          ))}
          {prompts.map(prompt => (
            <div key={prompt.clientId} className="chat-item">
              {prompt.status === 'unconfirmed'
                ? <UnconfirmedPrompt prompt={prompt} onPutBack={onPutBack} onForget={onForget} />
                : <Message message={toMessage(prompt)} note="Sending…" />}
            </div>
          ))}
        </div>
      </div>
      {hasNewBelow && (
        <button type="button" className="chat-new-below" onClick={scrollToEnd}>New text below</button>
      )}
    </div>
  );
};

export default Conversation;
