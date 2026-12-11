import React, { useState } from 'react';
import { RadioChoice } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeTask } from './workApi';
import WorkDialog from './WorkDialog';
import { describeKey } from './workTexts';

const PRIORITIES = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(number => ({ value: number, label: number }));

const PriorityDialog = ({ task, onClose }) => {
  const { workspace } = useWork();
  const { save, progress, failure } = useSave();
  const [priority, setPriority] = useState(task.priority);
  const { key, items, title, isPrioritySetByHand, rankedPriority } = task;
  const names = describeKey(key);
  const isJoined = items.length > 1;

  const savePriority = async (newPriority, doneText) => {
    const isSaved = await save(async () => {
      // Each DevOps task has its own priority, and joined tasks show the highest one.
      for (const item of items) {
        await changeTask(workspace, key, { priority: newPriority, taskId: item.id });
      }
    });
    if (isSaved) onClose({ text: doneText });
  };

  const secondAction = isPrioritySetByHand && {
    label: rankedPriority == null ? 'Remove my priority' : `Use Claude's priority ${rankedPriority} again`,
    run: () => savePriority(null, rankedPriority == null
      ? `${names} ${isJoined ? 'have' : 'has'} no priority now.`
      : `${names} ${isJoined ? 'have' : 'has'} Claude's priority ${rankedPriority} again.`),
  };

  return (
    <WorkDialog
      title={`Which priority should ${names} have?`}
      confirmLabel={priority ? `Save priority ${priority}` : 'Save the priority'}
      onConfirm={() => savePriority(priority, `${names} ${isJoined ? 'have' : 'has'} priority ${priority} now.`)}
      progress={progress}
      failure={failure}
      secondAction={secondAction}
      onClose={onClose}
    >
      <p className="work-dialog-subject">{title}</p>
      <RadioChoice
        className="work-choice work-choice-numbers"
        legend="10 is the most important, 1 the least"
        options={PRIORITIES}
        value={priority}
        onChange={setPriority}
        missingMessage="Choose a number."
      />
      <p className="work-small">
        Your number stays when Claude ranks the tasks again.
        {isJoined && ' Both tasks get it, because they are done together.'}
      </p>
    </WorkDialog>
  );
};

export default PriorityDialog;
