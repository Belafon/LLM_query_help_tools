import React from 'react';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeTask } from './workApi';
import WorkDialog from './WorkDialog';
import { describeKey } from './workTexts';

const UnlinkSessionDialog = ({ taskKey, session, onClose }) => {
  const { workspace } = useWork();
  const { save, progress, failure } = useSave();
  const names = describeKey(taskKey);

  const confirm = async () => {
    if (!await save(() => changeTask(workspace, taskKey, { unlinkSession: session.id }))) return;
    onClose({ text: `The session is no longer listed under ${names}.` });
  };

  return (
    <WorkDialog
      title={`Remove this session from ${names}?`}
      confirmLabel={`Remove it from ${names}`}
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      <p className="work-dialog-subject">{session.title || 'Session without a title'}</p>
      <p>The page will not list it under this task again. The Claude session itself is not changed.</p>
    </WorkDialog>
  );
};

export default UnlinkSessionDialog;
