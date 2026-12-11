import React, { useState } from 'react';
import { TextField } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { saveStatus } from './workApi';
import WorkDialog from './WorkDialog';

const MAX_LENGTH = 300;

const EditStatusDialog = ({ taskKey, subtaskId, subject, status, onClose }) => {
  const { workspace } = useWork();
  const { save, progress, failure } = useSave();
  const [texts, setTexts] = useState({
    now: status?.now || '',
    last: status?.last || '',
    next: status?.next || '',
    needsYou: status?.needsYou || '',
  });

  const fieldProps = name => ({
    value: texts[name],
    onChange: value => setTexts({ ...texts, [name]: value }),
    maxLength: MAX_LENGTH,
  });
  const confirm = async () => {
    const trimmed = Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, text.trim()]));
    if (await save(() => saveStatus(workspace, taskKey, { subtask: subtaskId, ...trimmed }))) onClose();
  };

  return (
    <WorkDialog
      title={`What is the status of ${subject}?`}
      confirmLabel="Save as the newest status"
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      {status && <p className="work-small">The old status stays in the history.</p>}
      <TextField label="Now: how far is the work?" missingMessage="Write how far the work is." {...fieldProps('now')} />
      <TextField label="Last: what was finished last?" {...fieldProps('last')} />
      <TextField label="Next: what happens next?" {...fieldProps('next')} />
      <TextField label="Needs you: what do you have to do yourself?" hint="Leave it empty when there is nothing." {...fieldProps('needsYou')} />
    </WorkDialog>
  );
};

export default EditStatusDialog;
