import React, { useState } from 'react';

/** Ends Claude here, so that the user can continue the same session in a terminal. */
const ContinueInTerminal = ({ sessionId, cwd, isWorking, onEnd, onClose }) => {
  const [result, setResult] = useState('');
  const command = `cd "${cwd}"; claude --resume ${sessionId}`;

  const endAndCopy = async () => {
    onEnd();
    try {
      await navigator.clipboard.writeText(command);
      setResult('Claude has ended here and the command is copied. Paste it into a terminal.');
    } catch {
      setResult('Claude has ended here. Copy the command above into a terminal.');
    }
  };

  return (
    <div
      className="chat-terminal"
      role="group"
      aria-label="Continue in a terminal"
      onKeyDown={event => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <p>
        A session can be open in only one place. Claude ends here, and you continue with this command in a terminal.
        {isWorking && ' Claude is working right now, and its current answer stops.'}
      </p>
      <pre>{command}</pre>
      <p role="status">{result}</p>
      <div className="chat-buttons">
        {!result && (
          <button type="button" className="work-button chat-main-button" autoFocus onClick={endAndCopy}>
            End Claude here and copy the command
          </button>
        )}
        <button type="button" className="work-button" onClick={onClose}>{result ? 'Close this note' : 'Cancel'}</button>
      </div>
    </div>
  );
};

export default ContinueInTerminal;
