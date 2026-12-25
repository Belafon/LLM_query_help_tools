import React, { useState } from 'react';
import { RadioChoice, TextField } from './DialogFields';
import useSave from './useSave';
import { useWork } from './WorkActions';
import { changeReviewNote, changeTask } from './workApi';
import WorkDialog from './WorkDialog';
import { describeKey } from './workTexts';

// The backend has the same limit
const MAX_NOTE_LENGTH = 300;
// The backend knows the same names, and WorkPage.css has their looks
const COLORS = ['purple', 'pink', 'red', 'orange', 'green', 'blue', 'gray'];

const lookOf = color => `work-note work-note-${color}`;
const COLOR_CHOICES = COLORS.map(color => ({
  value: color,
  label: <span className={lookOf(color)}>{color.charAt(0).toUpperCase() + color.slice(1)}</span>,
}));

/** An older backend sends no label and cannot save one. */
export const canChangeNote = item => item.note !== undefined;

/*
 * What can have a label is an "item": a task, or a change of colleagues on the Reviews page. A change has no number
 * of its own, so the label belongs to its pull requests.
 */
const nameOf = item => (item.items ? describeKey(item.key) : 'this change');
const sendNote = (workspace, item, change) => (
  item.items
    ? changeTask(workspace, item.key, change)
    : changeReviewNote(workspace, item.pullRequests.map(({ id }) => id), change)
);

const putCursorAtEnd = ({ target }) => target.setSelectionRange(target.value.length, target.value.length);

/** Most labels are one line, so Enter saves. */
const saveWithEnter = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.currentTarget.form.requestSubmit();
};

export const NoteDialog = ({ item, onClose }) => {
  const { workspace } = useWork();
  const { save, progress, failure } = useSave();
  const [note, setNote] = useState(item.note);
  const [color, setColor] = useState(item.noteColor || COLORS[0]);
  const saveNote = async change => {
    if (await save(() => sendNote(workspace, item, change))) onClose();
  };

  return (
    <WorkDialog
      title={`Your label for ${nameOf(item)}`}
      confirmLabel="Save the label"
      onConfirm={() => saveNote({ note: note.trim(), noteColor: color })}
      progress={progress}
      failure={failure}
      secondAction={item.note && { label: 'Remove the label', run: () => saveNote({ note: '' }) }}
      onClose={onClose}
    >
      <p className="work-dialog-subject">{item.title}</p>
      <TextField
        label="Label or note"
        hint="Only for you: it stays on this PC and does not go to DevOps. Enter saves, Shift+Enter starts a new line."
        value={note}
        onChange={setNote}
        missingMessage={item.note ? '' : 'Write the label first.'}
        maxLength={MAX_NOTE_LENGTH}
        onFocus={putCursorAtEnd}
        onKeyDown={saveWithEnter}
        data-first-focus=""
      />
      <RadioChoice legend="Color" className="work-choice work-choice-colors" options={COLOR_CHOICES} value={color} onChange={setColor} />
    </WorkDialog>
  );
};

/** The label itself. A click changes it. */
export const ItemNote = ({ item }) => {
  const { openDialog } = useWork();
  if (!item.note) return null;
  return (
    <button type="button" className={lookOf(item.noteColor)} title="Your label. Click to change it." onClick={() => openDialog(NoteDialog, { item })}>
      {item.note}
    </button>
  );
};

/** The label in a list where it cannot be changed */
export const FixedNote = ({ item }) => (item.note ? <span className={lookOf(item.noteColor)} title="Your label">{item.note}</span> : null);

/**
 * Visible only while the mouse or the keyboard is in the row of the item (WorkPage.css). It stays when the item has a
 * label, so that the focus can return to it after the dialog.
 */
export const NoteButton = ({ item }) => {
  const { openDialog } = useWork();
  if (!canChangeNote(item)) return null;
  const label = `${item.note ? 'Change your label on' : 'Add your own label to'} ${nameOf(item)}`;
  return (
    <button type="button" className="work-note-add" title={label} aria-label={label} onClick={() => openDialog(NoteDialog, { item })}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 2.5h5.6l6.2 6.2-5.1 5.1L2.5 7.6z" />
        <circle cx="5.3" cy="5.5" r=".9" fill="currentColor" stroke="none" />
      </svg>
    </button>
  );
};
