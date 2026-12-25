import React from 'react';
import SessionChat from './work/chat/SessionChat';
// The chat uses the colours and buttons of the work pages
import './work/WorkPage.css';

/**
 * The chat of one Claude session, in a column on the right of the review page. It works for every session,
 * also of a task that is not active, which the Desktop page does not show.
 * "chat" is { workspace, session: { id, cwd, title, tokens, cacheWarmUntil } }.
 */
const ReviewChatPanel = ({ chat, onClose }) => {
  const { workspace, session } = chat;
  return (
    <aside className="work-page review-chat-panel" aria-label="Claude chat">
      <SessionChat
        workspace={workspace}
        session={{ ...session, cache: { warmUntil: session.cacheWarmUntil } }}
        onClose={onClose}
      />
    </aside>
  );
};

export default ReviewChatPanel;
