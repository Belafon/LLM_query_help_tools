import React, { useId, useState } from 'react';
import ChatMarkdown from './ChatMarkdown';
import { MODES } from './chatTexts';
import RefuseForm from './RefuseForm';

const WORK_MODES = MODES.filter(({ id }) => id !== 'plan');
const USUAL_WORK_MODE = 'auto';

const PlanRequest = ({ request: { plan }, onAnswer }) => {
  const [mode, setMode] = useState(USUAL_WORK_MODE);
  const [isChanging, setIsChanging] = useState(false);
  const modeId = useId();

  return (
    <>
      <div className="chat-request-content" tabIndex={-1} data-item="" data-scrolls="">
        <h3>Claude has a plan and waits for your approval</h3>
        {plan ? <ChatMarkdown text={plan} /> : <p>Claude sent no text with this plan. Look for it in the conversation above.</p>}
      </div>
      {isChanging ? (
        <RefuseForm
          label="What should Claude change in the plan?"
          sendText="Send this, Claude changes the plan"
          isRequired
          onSend={message => onAnswer({ decision: 'deny', message })}
          onBack={() => setIsChanging(false)}
        />
      ) : (
        <>
          <div className="chat-plan-mode">
            <label htmlFor={modeId}>After you approve:</label>
            <select id={modeId} value={mode} onChange={event => setMode(event.target.value)}>
              {WORK_MODES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select>
            <span className="work-small">{WORK_MODES.find(({ id }) => id === mode).explanation}</span>
          </div>
          <div className="chat-buttons">
            <button
              type="button"
              className="work-button chat-main-button"
              data-part-start=""
              onClick={() => onAnswer({ decision: 'allow', mode })}
            >
              Approve the plan and start the work
            </button>
            <button type="button" className="work-button" onClick={() => setIsChanging(true)}>Ask for changes…</button>
          </div>
        </>
      )}
    </>
  );
};

export default PlanRequest;
