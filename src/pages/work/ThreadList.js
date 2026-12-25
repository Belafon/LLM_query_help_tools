import React, { useId, useState } from 'react';
import ChatMarkdown from './chat/ChatMarkdown';
import { describeMoment } from './workTexts';
import './ThreadList.css';

/** The whole conversation of a thread, with the way to answer it in DevOps */
const Conversation = ({ thread, id }) => (
  <div id={id} className="review-thread-detail">
    {(thread.comments || []).map((comment, index) => (
      <div key={comment.id ?? index} className="review-comment">
        <div className="work-small">{comment.by}, {describeMoment(comment.at)}</div>
        <ChatMarkdown text={comment.text} />
      </div>
    ))}
    <a href={thread.url} target="_blank" rel="noopener noreferrer">Open the thread in DevOps</a>
  </div>
);

/** "renderState" returns the label of one thread, for example who has to act on it. A click opens the conversation. */
const Thread = ({ thread, renderState }) => {
  const [isOpen, setIsOpen] = useState(false);
  const detailId = useId();
  const text = thread.text || thread.decision?.question;
  return (
    <li className="review-thread">
      <button
        type="button"
        className="review-thread-text"
        data-item=""
        aria-expanded={isOpen}
        aria-controls={isOpen ? detailId : undefined}
        title={isOpen ? 'Hide the conversation' : 'Show the whole conversation'}
        onClick={() => setIsOpen(!isOpen)}
      >
        {text || <q>{thread.firstLine}</q>}
      </button>
      <div className="review-thread-end">
        {thread.file && (
          <span className="review-file" title={thread.file.fullPath}>
            {thread.file.path}{thread.file.line ? `:${thread.file.line}` : ''}
          </span>
        )}
        {renderState(thread)}
      </div>
      {isOpen && <Conversation thread={thread} id={detailId} />}
    </li>
  );
};

/** The comment threads of one PR: the open ones, and the resolved ones behind a button. */
const ThreadList = ({ threads, renderState }) => {
  const [isResolvedShown, setIsResolvedShown] = useState(false);
  const resolvedId = useId();
  const open = threads.filter(thread => !thread.isResolved);
  const resolved = threads.filter(thread => thread.isResolved);
  return (
    <>
      {open.length > 0 && (
        <ul className="review-threads">
          {open.map(thread => <Thread key={thread.id} thread={thread} renderState={renderState} />)}
        </ul>
      )}
      {resolved.length > 0 && (
        <>
          <button
            type="button"
            className="work-link review-resolved-toggle"
            aria-expanded={isResolvedShown}
            aria-controls={isResolvedShown ? resolvedId : undefined}
            onClick={() => setIsResolvedShown(!isResolvedShown)}
          >
            {isResolvedShown ? 'Hide resolved' : `${resolved.length} resolved`}
          </button>
          {isResolvedShown && (
            <ul id={resolvedId} className="review-threads review-threads-resolved">
              {resolved.map(thread => <Thread key={thread.id} thread={thread} renderState={renderState} />)}
            </ul>
          )}
        </>
      )}
    </>
  );
};

export default ThreadList;
