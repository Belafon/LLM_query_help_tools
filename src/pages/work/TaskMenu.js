import React from 'react';
import ChangeStateDialog from './ChangeStateDialog';
import MoveTaskDialog from './MoveTaskDialog';
import PriorityDialog from './PriorityDialog';
import SmallMenu from './SmallMenu';
import SplitDialog from './SplitDialog';
import { canChangeNote, NoteDialog } from './TaskNote';
import { canChangeTask, useWork } from './WorkActions';

const STATE_LABELS = {
  Active: 'Set to Active in DevOps',
  Waiting: 'Set to Waiting in DevOps',
  Resolved: 'Set to Resolved in DevOps',
  New: 'Set back to New in DevOps',
};

/** The rare actions for one task. Each one opens a dialog, so a wrong click changes nothing. */
const TaskMenu = ({ task }) => {
  const { openDialog } = useWork();
  if (!canChangeTask(task)) return null;

  const actions = Object.entries(STATE_LABELS)
    .filter(([state]) => task.items.some(item => item.state !== state))
    .map(([state, label]) => ({
      label,
      run: () => openDialog(ChangeStateDialog, { shownTask: task, state }),
    }));
  if (task.desktop) {
    actions.push({ label: 'Move to another desktop', run: () => openDialog(MoveTaskDialog, { task }) });
  }
  // Only the Desktop page knows the subtasks. A task that has some shows them with an own button.
  if (task.split === null) {
    actions.push({ label: 'Split into subtasks', run: () => openDialog(SplitDialog, { task }) });
  }
  actions.push({ label: 'Change the priority', run: () => openDialog(PriorityDialog, { task }) });

  if (canChangeNote(task)) {
    actions.push({ label: task.note ? 'Change your label' : 'Add your own label', run: () => openDialog(NoteDialog, { item: task }) });
  }

  return <SmallMenu label="Change this task" actions={actions} />;
};

export default TaskMenu;
