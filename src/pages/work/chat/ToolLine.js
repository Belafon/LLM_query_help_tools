import React, { useId, useState } from 'react';
import { describeTool, describeToolDetails } from './chatTexts';

const ToolDetails = ({ tool, id }) => {
  const labels = describeToolDetails(tool.name);
  return (
    <div id={id} className="chat-tool-details">
      <h4>{labels.input}</h4>
      <pre>{tool.input || 'Nothing'}</pre>
      <h4>{labels.result}</h4>
      {tool.isRunning ? <p className="work-small">Nothing yet</p> : <pre>{tool.result || 'Nothing'}</pre>}
      {tool.isShortened && <p className="work-small">Long texts are cut here after 4,000 characters.</p>}
    </div>
  );
};

/** One quiet line for something that Claude did. A click opens the details. */
const ToolLine = ({ tool, waitsForUser }) => {
  const [isOpen, setIsOpen] = useState(false);
  const detailsId = useId();
  const { label, title } = describeTool(tool);

  return (
    <div className="chat-tool">
      <button
        type="button"
        className="chat-tool-line"
        data-item=""
        aria-expanded={isOpen}
        aria-controls={isOpen ? detailsId : undefined}
        title={tool.title}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="chat-tool-label">{label}</span>
        <span className="chat-tool-title">{title}</span>
        {tool.isRunning && !waitsForUser && <span className="chat-tool-running">running</span>}
        {tool.isRunning && waitsForUser && <span className="chat-tool-waiting">waits for you</span>}
        {tool.isError && <span className="chat-tool-failed">failed or refused</span>}
      </button>
      {isOpen && <ToolDetails tool={tool} id={detailsId} />}
    </div>
  );
};

export default ToolLine;
