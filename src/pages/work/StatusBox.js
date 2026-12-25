import React, { useEffect, useId, useState } from 'react';
import EditStatusDialog from './EditStatusDialog';
import { StatusLabel } from './TaskRow';
import { useWork } from './WorkActions';
import { fetchStatusHistory } from './workApi';
import { describeAge, describeMoment, describeSubtask } from './workTexts';

const WRITERS = { claude: 'Claude', user: 'You', devops: 'DevOps' };

const describeStep = step => (/^step\b/i.test(step) ? step : `Step ${step}`);

const Line = ({ name, children }) => (
  children ? (
    <>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </>
  ) : null
);

const HistoryEntry = ({ entry, subtask }) => (
  <li>
    <div className="work-small">
      {describeMoment(entry.at)}, {WRITERS[entry.source] || entry.source}
      {subtask && `, about ${subtask}`}
      {entry.step && `. ${describeStep(entry.step)}`}
    </div>
    <dl>
      <Line name="Now">{entry.now}</Line>
      <Line name="Last">{entry.last}</Line>
      <Line name="Next">{entry.next}</Line>
      <Line name="Needs you">{entry.needsYou}</Line>
    </dl>
  </li>
);

/** "version" changes with every new status, and then the open history is loaded again. */
const History = ({ id, taskKey, subtaskId, version }) => {
  const { workspace } = useWork();
  const [entries, setEntries] = useState(null);
  const [failure, setFailure] = useState(null);
  const [tryCount, setTryCount] = useState(0);

  useEffect(() => {
    let isOutdated = false;
    const unlessOutdated = update => value => { if (!isOutdated) update(value); };
    setFailure(null);
    fetchStatusHistory(workspace, taskKey).then(unlessOutdated(setEntries), unlessOutdated(setFailure));
    return () => { isOutdated = true; };
  }, [workspace, taskKey, version, tryCount]);

  const isWholeTask = subtaskId === null;
  const shownEntries = entries?.filter(entry => isWholeTask || entry.subtask === subtaskId);
  return (
    <div id={id} className="desk-history">
      {failure && (
        <p className="work-failure" role="alert">
          {failure.message}{' '}
          <button type="button" className="work-link" onClick={() => setTryCount(tryCount + 1)}>Load the history again</button>
        </p>
      )}
      {!entries && !failure && <p className="work-muted" role="status">Loading the history…</p>}
      {shownEntries && (
        <ol className="desk-list">
          {shownEntries.map((entry, index) => (
            <HistoryEntry key={`${entry.at} ${index}`} entry={entry} subtask={isWholeTask && describeSubtask(entry)} />
          ))}
        </ol>
      )}
    </div>
  );
};

/**
 * The status of a task, or of one of its subtasks. "owner" is the object of the backend that carries the status.
 * "subject" names the owner in the dialog. The newest status of a task can be about one of its subtasks. Shows nothing when the backend is too old to send a status.
 * "onOpenSession" gets the session in which the user answers a "Needs you".
 */
const StatusBox = ({ owner, taskKey, subtaskId = null, subject, now, onOpenSession }) => {
  const { openDialog } = useWork();
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const historyId = useId();
  const { status, lastEvent, openNeeds = [], isStatusMaybeOld, statusCount } = owner;
  if (status === undefined) return null;
  const isWholeTask = subtaskId === null;
  const subtaskOfStatus = isWholeTask && status ? describeSubtask(status) : '';

  const editButton = (
    <button
      type="button"
      className="work-link"
      onClick={() => openDialog(EditStatusDialog, {
        // The texts about one subtask are no start for a status of the whole task.
        taskKey, subtaskId, subject, status: subtaskOfStatus ? null : status,
      })}
    >
      {!status && 'Write a status yourself'}
      {status && (subtaskOfStatus ? 'Write a status for the whole task' : 'Edit status')}
    </button>
  );
  const hasOlderStatus = statusCount > (status ? 1 : 0);
  const historyButton = hasOlderStatus && (
    <button
      type="button"
      className="work-link"
      aria-expanded={isHistoryOpen}
      aria-controls={isHistoryOpen ? historyId : undefined}
      onClick={() => setIsHistoryOpen(!isHistoryOpen)}
    >
      {isHistoryOpen ? 'Hide the history' : `History (${statusCount})`}
    </button>
  );

  return (
    <div className={`desk-status ${subtaskId ? 'desk-status-small' : ''} ${status ? '' : 'desk-status-none'}`} data-part="task">
      {!status && <p className="work-muted">No session has reported a status yet</p>}
      {!status && lastEvent && (
        <p>
          Last in DevOps: {lastEvent.text}
          <span className="work-small"> ({describeAge(lastEvent.at, now)})</span>
        </p>
      )}
      {status && (
        <>
          {subtaskOfStatus && <p className="work-small">This status is about {subtaskOfStatus}.</p>}
          <dl>
            <dt>Now</dt>
            <dd className="desk-status-now">{status.now}</dd>
            <Line name="Last">
              {status.last && (
                <>
                  {status.last}
                  {status.lastSource === 'devops' && (
                    <span className="work-small"> (seen in DevOps {describeAge(status.lastAt, now)})</span>
                  )}
                </>
              )}
            </Line>
            <Line name="Next">{status.next}</Line>
          </dl>
          {openNeeds.map(need => (
            <div key={need.subtask ?? ''} className="desk-status-need">
              <StatusLabel kind="you">
                Needs you{isWholeTask && need.subtask != null && ` for ${describeSubtask(need)}`}: {need.text}
              </StatusLabel>
              {need.askedIn && onOpenSession && (
                <button
                  type="button"
                  className="work-link"
                  title={`Open the chat of the Claude session that asks: ${need.askedIn.title || 'without a title'}`}
                  onClick={() => onOpenSession(need.askedIn)}
                >
                  Open the session
                </button>
              )}
            </div>
          ))}
          {isStatusMaybeOld && (
            <p className="desk-status-old">This status may be out of date, a session worked after it.</p>
          )}
        </>
      )}
      <div className="desk-status-end">
        {status && (
          <span className="work-small" title={new Date(status.at).toLocaleString()}>
            {status.step && `${describeStep(status.step)}. `}
            Written by {status.sessionId ? 'Claude' : 'you'} {describeAge(status.at, now)}
          </span>
        )}
        <span className="desk-status-actions">{historyButton}{editButton}</span>
      </div>
      {isHistoryOpen && (
        <History
          id={historyId}
          taskKey={taskKey}
          subtaskId={subtaskId}
          version={`${statusCount} ${status?.at} ${status?.lastAt}`}
        />
      )}
    </div>
  );
};

export default StatusBox;
