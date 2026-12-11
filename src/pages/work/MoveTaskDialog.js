import React, { useState } from 'react';
import { RadioChoice } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeTask } from './workApi';
import WorkDialog from './WorkDialog';
import { DESKTOP_NUMBERS, desktopPath } from './workPaths';
import { countOf, describeKey } from './workTexts';

const AUTOMATIC = 'automatic';

const MoveTaskDialog = ({ task, onClose }) => {
  const { workspace, activeCounts } = useWork();
  const { save, progress, failure } = useSave();
  const [choice, setChoice] = useState(null);
  const names = describeKey(task.key);

  const options = [
    ...DESKTOP_NUMBERS.filter(number => number !== task.desktop.number).map(number => ({
      value: number,
      label: `Desktop ${number}`,
      note: activeCounts && countOf(activeCounts[number] || 0, 'active task'),
    })),
    {
      value: AUTOMATIC,
      label: 'Choose automatically',
      note: 'By its Claude sessions, repo copies and related tasks',
    },
  ];
  const isAutomatic = choice === AUTOMATIC;

  const confirm = async () => {
    if (!await save(() => changeTask(workspace, task.key, { desktop: isAutomatic ? null : choice }))) return;
    onClose(isAutomatic
      ? { text: `The desktop of ${names} is now chosen automatically.` }
      : {
        text: `${names} ${task.items.length > 1 ? 'are' : 'is'} now on desktop ${choice}.`,
        link: { to: desktopPath(workspace, choice, task.key), text: `Open it on desktop ${choice}` },
      });
  };

  return (
    <WorkDialog
      title={`To which desktop do you want to move ${names}?`}
      confirmLabel={choice && !isAutomatic ? `Move to desktop ${choice}` : isAutomatic ? 'Choose automatically' : 'Move'}
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      <p>
        Now it is on desktop {task.desktop.number}. Only these pages change: open windows and Claude sessions stay
        where they are.
      </p>
      <RadioChoice
        legend="New desktop"
        options={options}
        value={choice}
        onChange={setChoice}
        missingMessage="Choose the new desktop."
      />
    </WorkDialog>
  );
};

export default MoveTaskDialog;
