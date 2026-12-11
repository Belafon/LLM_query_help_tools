import React, { useState } from 'react';
import { SEND_KEYS, SENDS_TEXT } from '../shortcuts/shortcutTexts';
import { isPlainEnter } from './keys';
import { addPictures, addressOfPicture, findPictures } from './pastedPictures';

const PLACEHOLDERS = {
  waitingForYou: 'Write to Claude. It reads this only after you decide above',
  working: 'Write to Claude. It reads this after its current step',
};

const Pictures = ({ pictures, onRemove }) => (
  <ul className="chat-pictures">
    {pictures.map((picture, index) => (
      <li key={picture.id}>
        <img src={addressOfPicture(picture)} alt={`Pasted, number ${index + 1}`} />
        <button type="button" className="work-link" onClick={() => onRemove(picture.id)}>Remove picture {index + 1}</button>
      </li>
    ))}
  </ul>
);

/** "onSend" is called only when there is something to send. "children" stand left of the Send button. */
const PromptBox = ({ draft, state, isLocked, isConnected, onSend, ref, children }) => {
  const [problem, setProblem] = useState('');
  const { text, setText, pictures, setPictures } = draft;
  const canSend = isConnected && !isLocked && text.trim();

  const send = () => {
    if (canSend) onSend();
  };

  const pastePictures = async event => {
    const files = findPictures(event.clipboardData);
    if (!files.length) return;
    event.preventDefault();
    setProblem('');
    try {
      setPictures(await addPictures(pictures, files));
    } catch (error) {
      setProblem(error.message);
    }
  };

  return (
    <div className="chat-prompt-box">
      {/* The hidden copy of the text in "data-text" makes the box as high as its text */}
      <div className="chat-growing" data-text={text}>
        <textarea
          ref={ref}
          rows={2}
          data-part-start=""
          aria-label="Prompt for Claude. Enter sends it, Shift and Enter makes a new line"
          placeholder={PLACEHOLDERS[state] || 'Write to Claude'}
          value={text}
          readOnly={isLocked}
          onChange={event => setText(event.target.value)}
          onPaste={pastePictures}
          onKeyDown={event => {
            if (!isPlainEnter(event)) return;
            event.preventDefault();
            send();
          }}
        />
      </div>
      {pictures.length > 0 && (
        <Pictures pictures={pictures} onRemove={id => setPictures(pictures.filter(picture => picture.id !== id))} />
      )}
      {pictures.length > 0 && !text.trim() && <p className="work-small">Write something about the picture, then you can send it.</p>}
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
      <div className="chat-prompt-end">
        {children}
        <span className="work-small chat-key-hint">Shift+Enter: new line</span>
        <button type="button" className="work-button chat-main-button" aria-disabled={!canSend} onClick={send} {...SENDS_TEXT}>Send</button>
        <kbd>{SEND_KEYS}</kbd>
      </div>
    </div>
  );
};

export default PromptBox;
