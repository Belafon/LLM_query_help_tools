import React, { useState } from 'react';
import { RadioChoice, TextField } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeState, fetchTask } from './workApi';
import WorkDialog from './WorkDialog';
import { DESKTOP_NUMBERS, desktopPath } from './workPaths';
import { countOf, describeKey } from './workTexts';

const MAX_COMMENT_LENGTH = 300;

const CONSEQUENCES = {
  Active: 'Your team sees in DevOps that you are working on it.',
  Waiting: 'On My work it moves to “Waiting for someone else”.',
  Resolved: 'It is then no longer one of your open tasks.',
  New: 'On My work it moves back to “Not started”.',
};

function describeDesktops(activeCounts, suggestion) {
  return DESKTOP_NUMBERS.map(number => ({
    value: number,
    label: `Desktop ${number}`,
    note: number === suggestion?.number
      ? `Suggested: ${suggestion.reason}`
      : activeCounts && countOf(activeCounts[number] || 0, 'active task'),
  }));
}

/**
 * Asks before the state changes in DevOps. "shownTask" is the task as the page showed it, so a change that
 * somebody else made in the meantime is noticed.
 */
const ChangeStateDialog = ({ shownTask, state, onClose }) => {
  const { workspace, activeCounts } = useWork();
  const { save, progress, failure } = useSave();
  // Becomes null when no task has this key any more, for example after only one of two joined tasks was changed.
  const [task, setTask] = useState(shownTask);
  const suggestion = shownTask.suggestedDesktop || shownTask.desktop;
  const [desktop, setDesktop] = useState(suggestion?.number);
  const [comment, setComment] = useState('');

  const { key } = shownTask;
  const names = describeKey(key);
  const isStarting = state === 'Active';
  const isWaiting = state === 'Waiting';

  const loadNewestTask = () => fetchTask(workspace, key).then(setTask, () => {});
  const sendState = async () => {
    const choice = isStarting ? { state, desktop } : { state, comment: comment.trim() };
    try {
      await changeState(workspace, task, choice);
    } catch (error) {
      const loaded = loadNewestTask();
      if (error.isConflict) await loaded;
      throw error;
    }
  };
  const confirm = async () => {
    if (!await save(sendState)) return;
    onClose({
      text: `${names} ${task.items.length > 1 ? 'are' : 'is'} now ${state} in DevOps.`,
      link: isStarting && { to: desktopPath(workspace, desktop, key), text: `Open it on desktop ${desktop}` },
    });
  };

  return (
    <WorkDialog
      title={`Set ${names} to ${state} in DevOps?`}
      confirmLabel={task && `Set to ${state} in DevOps`}
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      {!task && <p>Close this window to see your tasks as they are now.</p>}
      {task && (
        <>
          <ul className="work-dialog-tasks">
            {task.items.map(item => (
              <li key={item.id}>
                #{item.id} {item.title || item.devopsTitle}
                <div className="work-small">State in DevOps now: {item.state}</div>
              </li>
            ))}
          </ul>
          <p>{CONSEQUENCES[state]}</p>
          {isStarting && (
            <RadioChoice
              legend="Desktop where you work on it"
              options={describeDesktops(activeCounts, suggestion)}
              value={desktop}
              onChange={setDesktop}
              missingMessage="Choose the desktop where you work on it."
            />
          )}
          {isWaiting && (
            <TextField
              label="What does it wait for?"
              hint="Your team sees this line as a comment in DevOps."
              value={comment}
              onChange={setComment}
              missingMessage="Write what the task waits for."
              maxLength={MAX_COMMENT_LENGTH}
              isOneLine
            />
          )}
        </>
      )}
    </WorkDialog>
  );
};

export default ChangeStateDialog;
