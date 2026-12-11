import React, { useId, useState } from 'react';
import { SENDS_TEXT } from '../shortcuts/shortcutTexts';
import { isPlainEnter } from './keys';

/** Asks what Claude should do instead. The text goes to Claude. */
const RefuseForm = ({ label, sendText, isRequired = false, onSend, onBack }) => {
  const [reason, setReason] = useState('');
  const fieldId = useId();
  const canSend = !isRequired || reason.trim();

  const send = event => {
    event?.preventDefault();
    if (canSend) onSend(reason.trim());
  };

  return (
    <form className="chat-refuse" onSubmit={send}>
      <label htmlFor={fieldId}>{label}</label>
      <textarea
        id={fieldId}
        rows={2}
        autoFocus
        value={reason}
        onChange={event => setReason(event.target.value)}
        onKeyDown={event => {
          if (isPlainEnter(event)) send(event);
          if (event.key === 'Escape') onBack();
        }}
      />
      <div className="chat-buttons">
        <button type="submit" className="work-button chat-main-button" aria-disabled={!canSend} {...SENDS_TEXT}>{sendText}</button>
        <button type="button" className="work-button" onClick={onBack}>Back</button>
      </div>
    </form>
  );
};

export default RefuseForm;
