import React, { useRef, useState } from 'react';
import { SelectField, TextField } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeTask } from './workApi';
import WorkDialog from './WorkDialog';
import { describeKey } from './workTexts';

const WHOLE_TASK = '';
const MAX_LENGTH = 1000;

// Only for this dialog. The backend gives a new subtask its real id, one that the status history never used.
let createdCount = 0;
const createSubtask = () => {
  createdCount += 1;
  return { id: `new ${createdCount}`, isNew: true, title: '', brief: '' };
};

const branchesOf = ({ repoRows = [] }) => repoRows.filter(row => row.branch);

/** Every branch of the task and its subtasks once, with all repos that have it. */
function collectBranches(task) {
  const reposByBranch = new Map();
  [task, ...(task.split?.subtasks || [])].flatMap(branchesOf).forEach(({ repo, branch }) => {
    reposByBranch.set(branch, new Set([...(reposByBranch.get(branch) || []), repo]));
  });
  return [...reposByBranch].map(([branch, repos]) => ({ id: branch, name: `${[...repos].join(', ')}: ${branch}` }));
}

function collectSessions(task) {
  return [task, ...(task.split?.subtasks || [])]
    .flatMap(({ sessions = [] }) => sessions)
    .map(({ id, title }) => ({ id, name: title || 'Session without a title' }));
}

/**
 * Returns { "<branch name or session id>": "<subtask id>" }, also for those that the dialog does not show, so that
 * they are saved again. What belongs to the whole task is missing. The first subtask that names something has it.
 */
function readOwners(task, savedIdsOf) {
  return Object.fromEntries(
    (task.split?.subtasks || []).flatMap(subtask => savedIdsOf(subtask).map(id => [id, subtask.id])).reverse(),
  );
}

/** Says which subtasks the dialog was opened with. The backend refuses to overwrite newer ones. */
const versionOf = task => task.split?.version ?? null;

const OwnerFields = ({ legend, things, owners, onChange, subtasks }) => {
  if (things.length === 0) return null;
  const options = [
    { value: WHOLE_TASK, label: 'The whole task' },
    ...subtasks.map(({ id, title }, index) => ({ value: id, label: `${index + 1}. ${title || 'Subtask without a title'}` })),
  ];
  const ownerOf = ({ id }) => (subtasks.some(subtask => subtask.id === owners[id]) ? owners[id] : WHOLE_TASK);
  return (
    <fieldset>
      <legend>{legend}</legend>
      {things.map(thing => (
        <SelectField
          key={thing.id}
          label={thing.name}
          options={options}
          value={ownerOf(thing)}
          onChange={owner => onChange({ ...owners, [thing.id]: owner })}
        />
      ))}
    </fieldset>
  );
};

const SubtaskFields = ({ subtask, number, isJustAdded, onChange, onRemove }) => (
  <fieldset className="work-subtask-fields">
    <legend>Subtask {number}</legend>
    <TextField
      label="What has to be done"
      value={subtask.title}
      onChange={title => onChange({ ...subtask, title })}
      missingMessage="Write what has to be done in this subtask."
      maxLength={MAX_LENGTH}
      autoFocus={isJustAdded}
      isOneLine
    />
    <TextField
      label="Explanation (optional)"
      value={subtask.brief}
      onChange={brief => onChange({ ...subtask, brief })}
      maxLength={MAX_LENGTH}
    />
    {onRemove && <button type="button" className="work-link" onClick={onRemove}>Remove subtask {number}</button>}
  </fieldset>
);

const RemoveSplitDialog = ({ task, onClose }) => {
  const { workspace } = useWork();
  const { save, progress, failure } = useSave();
  const names = describeKey(task.key);
  const confirm = async () => {
    if (await save(() => changeTask(workspace, task.key, { split: null, basedOn: versionOf(task) }))) onClose();
  };
  return (
    <WorkDialog
      title={`Delete all subtasks of ${names}?`}
      confirmLabel={`Delete all ${task.split.subtasks.length} subtasks`}
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      <p>
        Their titles and explanations are deleted. Branches, pull requests and Claude sessions stay and then belong to
        the whole task.
      </p>
    </WorkDialog>
  );
};

/** "task" is the version from when the dialog was opened, so new data does not overwrite what was typed. */
const SplitDialog = ({ task, onClose }) => {
  const { workspace, openDialog } = useWork();
  const { save, progress, failure } = useSave();
  const [reason, setReason] = useState(task.split?.reason || '');
  const [subtasks, setSubtasks] = useState(() => (
    task.split?.subtasks.map(({ id, title, brief }) => ({ id, title, brief: brief || '' }))
    || [createSubtask(), createSubtask()]
  ));
  const [branchOwners, setBranchOwners] = useState(() => readOwners(task, subtask => subtask.savedBranches));
  const [sessionOwners, setSessionOwners] = useState(() => readOwners(task, subtask => subtask.savedSessions));
  const [addedId, setAddedId] = useState(null);
  const addButtonRef = useRef(null);
  const names = describeKey(task.key);

  const addSubtask = () => {
    const added = createSubtask();
    setSubtasks([...subtasks, added]);
    setAddedId(added.id);
  };
  const changeSubtask = changed => {
    setSubtasks(subtasks.map(subtask => (subtask.id === changed.id ? changed : subtask)));
  };
  const removeSubtask = id => {
    setSubtasks(subtasks.filter(subtask => subtask.id !== id));
    addButtonRef.current.focus();
  };

  const confirm = async () => {
    const idsOwnedBy = (owners, subtaskId) => Object.keys(owners).filter(id => owners[id] === subtaskId);
    const split = {
      reason: reason.trim(),
      subtasks: subtasks.map(({ id, isNew, title, brief }) => ({
        id: isNew ? undefined : id,
        title: title.trim(),
        brief: brief.trim(),
        branches: idsOwnedBy(branchOwners, id),
        sessions: idsOwnedBy(sessionOwners, id),
      })),
    };
    if (await save(() => changeTask(workspace, task.key, { split, basedOn: versionOf(task) }))) onClose();
  };

  return (
    <WorkDialog
      title={task.split ? `Change the subtasks of ${names}` : `Into which subtasks do you want to split ${names}?`}
      confirmLabel="Save the subtasks"
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      secondAction={task.split && { label: 'Delete all subtasks', run: () => openDialog(RemoveSplitDialog, { task }) }}
      onClose={onClose}
    >
      <p className="work-small">
        Make a subtask only from a part that can be tested and merged alone. Subtasks exist only on this page, not in
        DevOps.
      </p>
      {subtasks.map((subtask, index) => (
        <SubtaskFields
          key={subtask.id}
          subtask={subtask}
          number={index + 1}
          isJustAdded={subtask.id === addedId}
          onChange={changeSubtask}
          onRemove={subtasks.length > 2 ? () => removeSubtask(subtask.id) : null}
        />
      ))}
      <button ref={addButtonRef} type="button" className="work-button" onClick={addSubtask}>Add another subtask</button>
      <TextField
        label="Why is the task split?"
        value={reason}
        onChange={setReason}
        missingMessage="Write why the task is split."
        maxLength={MAX_LENGTH}
      />
      <OwnerFields
        legend="Which subtask does each branch belong to?"
        things={collectBranches(task)}
        owners={branchOwners}
        onChange={setBranchOwners}
        subtasks={subtasks}
      />
      <OwnerFields
        legend="Which subtask does each Claude session work on?"
        things={collectSessions(task)}
        owners={sessionOwners}
        onChange={setSessionOwners}
        subtasks={subtasks}
      />
    </WorkDialog>
  );
};

export default SplitDialog;
