import React, { memo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const isWebAddress = address => /^(https?:|mailto:)/i.test(address || '');

// Claude also links files, for example [Chat.js](src/Chat.js). Here such a link would leave the page.
const ChatLink = ({ href, children }) => (
  isWebAddress(href)
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span className="chat-file-link" title={href}>{children}</span>
);

// Loading a picture would tell its website that, and when, this text was read.
const ChatPicture = ({ src, alt }) => (
  <ChatLink href={src}>{alt ? `Picture: ${alt} (not loaded)` : 'Picture (not loaded)'}</ChatLink>
);

const ChatTable = ({ children }) => (
  <div className="chat-table"><table>{children}</table></div>
);

const plugins = [remarkGfm];
const components = { a: ChatLink, img: ChatPicture, table: ChatTable };

/** Text of Claude. HTML in it is shown as text and never becomes part of the page. */
const ChatMarkdown = ({ text }) => (
  <div className="chat-markdown">
    <ReactMarkdown remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>
  </div>
);

export default memo(ChatMarkdown);
