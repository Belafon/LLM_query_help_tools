import React, { useState } from 'react';
import { describePermission, describeRule } from './chatTexts';
import RefuseForm from './RefuseForm';

const PermissionRequest = ({ request, onAnswer }) => {
  const [isRefusing, setIsRefusing] = useState(false);
  const { name, title, input, reason, alwaysAllow = [], isFromSubagent } = request;
  const { question, allow } = describePermission(name);

  return (
    <>
      <div className="chat-request-content">
        <h3>{question}</h3>
        {title && !input.includes(title) && <p>{title}</p>}
        <pre tabIndex={-1} data-item="" data-scrolls="">{input}</pre>
        {reason && <p className="work-small">Why you are asked: {reason}</p>}
        {isFromSubagent && <p className="work-small">A helper agent that Claude started wants to do this.</p>}
        {alwaysAllow.length > 0 && (
          <div className="work-small">
            “Always allow” also allows this from now on, without asking you:
            <ul>{alwaysAllow.map(rule => <li key={rule}>{describeRule(rule)}</li>)}</ul>
          </div>
        )}
      </div>
      {isRefusing ? (
        <RefuseForm
          label="Why not, or what should Claude do instead? You can leave this empty."
          sendText="Refuse"
          onSend={message => onAnswer({ decision: 'deny', message })}
          onBack={() => setIsRefusing(false)}
        />
      ) : (
        <div className="chat-buttons">
          <button type="button" className="work-button chat-main-button" data-part-start="" onClick={() => onAnswer({ decision: 'allow' })}>
            {allow}
          </button>
          {alwaysAllow.length > 0 && (
            <button type="button" className="work-button" onClick={() => onAnswer({ decision: 'allowAlways' })}>Always allow</button>
          )}
          <button type="button" className="work-button" onClick={() => setIsRefusing(true)}>Refuse…</button>
        </div>
      )}
    </>
  );
};

export default PermissionRequest;
