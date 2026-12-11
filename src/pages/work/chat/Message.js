import React, { memo, useState } from 'react';
import { describeMoment } from '../workTexts';
import ChatMarkdown from './ChatMarkdown';
import ToolLine from './ToolLine';

const LONG_PROMPT = { characters: 1500, lines: 16 };

function shortenPrompt(text) {
  const lines = text.split('\n');
  if (text.length <= LONG_PROMPT.characters && lines.length <= LONG_PROMPT.lines) return text;
  return `${lines.slice(0, LONG_PROMPT.lines).join('\n').slice(0, LONG_PROMPT.characters).trimEnd()}…`;
}

const PromptText = ({ text }) => {
  const [isWhole, setIsWhole] = useState(false);
  const shortText = shortenPrompt(text);
  return (
    <>
      <p className="chat-prompt-text">{isWhole ? text : shortText}</p>
      {shortText !== text && (
        <button type="button" className="work-link" onClick={() => setIsWhole(!isWhole)}>
          {isWhole ? 'Show only the beginning of this prompt' : 'Show the whole prompt'}
        </button>
      )}
    </>
  );
};

/** "note" says what happens with the prompt, for example that it is still being sent. */
const UserMessage = ({ message: { at, parts }, note }) => (
  <div className="chat-user" tabIndex={-1} data-item="">
    <div className="chat-prompt">
      <span className="work-sr-only">You wrote: </span>
      {parts.map((part, index) => <PromptText key={index} text={part.text} />)}
    </div>
    <span className="work-small">{note || describeMoment(at)}</span>
  </div>
);

const ClaudeMessage = ({ message: { parts }, waitingToolId }) => {
  const hasText = parts.some(part => part?.type === 'text');
  return (
    <div
      className={hasText ? 'chat-claude' : 'chat-claude chat-claude-tools'}
      tabIndex={hasText ? -1 : undefined}
      data-item={hasText ? '' : undefined}
    >
      {hasText && <span className="work-sr-only">Claude wrote: </span>}
      {parts.map((part, index) => (
        part?.type === 'tool'
          ? <ToolLine key={part.toolUseId} tool={part} waitsForUser={part.toolUseId === waitingToolId} />
          : part && <ChatMarkdown key={index} text={part.text} />
      ))}
    </div>
  );
};

const Message = ({ message, note, waitingToolId }) => {
  if (message.role === 'user') return <UserMessage message={message} note={note} />;
  if (message.role === 'notice') return <p className="chat-notice">{message.parts.map(part => part.text).join('\n')}</p>;
  return <ClaudeMessage message={message} waitingToolId={waitingToolId} />;
};

export default memo(Message);
