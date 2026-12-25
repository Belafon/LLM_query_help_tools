import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NoteDialog } from './TaskNote';
import { changeReviewNote, changeTask } from './workApi';

jest.mock('./workApi', () => ({ changeTask: jest.fn(), changeReviewNote: jest.fn() }));
jest.mock('./WorkActions', () => ({ useWork: () => ({ workspace: 'project', reload: async () => {} }) }));

beforeEach(() => {
  changeTask.mockReset().mockResolvedValue({ ok: true });
  changeReviewNote.mockReset().mockResolvedValue({ ok: true });
  // jsdom has no modal dialogs
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
});

function openDialog(note, noteColor) {
  const onClose = jest.fn();
  render(<NoteDialog item={{ key: '1001', items: [{ id: 1001 }], title: 'A task', note, noteColor }} onClose={onClose} />);
  return { onClose, field: screen.getByLabelText('Label or note') };
}

test('Enter saves the label, and Shift+Enter does not', async () => {
  const { onClose, field } = openDialog('');
  // Only a real browser refuses to send the form
  expect(field).toBeInvalid();
  fireEvent.change(field, { target: { value: ' Ask Eva ' } });
  fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
  expect(changeTask).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(changeTask.mock.calls).toEqual([['project', '1001', { note: 'Ask Eva', noteColor: 'purple' }]]);
});

test('the writing starts in the text, and the color of a label can be changed', async () => {
  const { onClose, field } = openDialog('Later', 'gray');
  expect(field).toHaveFocus();
  expect(screen.getByRole('radio', { name: 'Gray' })).toBeChecked();
  fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(changeTask).toHaveBeenLastCalledWith('project', '1001', { note: 'Later', noteColor: 'red' });
});

test('the label of a change of colleagues is saved for all its pull requests', async () => {
  const onClose = jest.fn();
  const change = { key: 'pr-11', title: 'Faster search', pullRequests: [{ id: 12 }, { id: 11 }], note: 'Later', noteColor: 'gray' };
  render(<NoteDialog item={change} onClose={onClose} />);
  fireEvent.keyDown(screen.getByLabelText('Label or note'), { key: 'Enter' });
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(changeReviewNote.mock.calls).toEqual([['project', [12, 11], { note: 'Later', noteColor: 'gray' }]]);
  expect(changeTask).not.toHaveBeenCalled();
});

test('a saved label can be removed, and a failed change keeps the dialog open', async () => {
  const { onClose, field } = openDialog('Ask Eva');
  expect(field).toHaveValue('Ask Eva');
  changeTask.mockRejectedValueOnce(new Error('The backend is not running.'));
  fireEvent.click(screen.getByRole('button', { name: 'Remove the label', hidden: true }));
  expect(await screen.findByText('The backend is not running.')).toBeInTheDocument();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove the label', hidden: true }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(changeTask).toHaveBeenLastCalledWith('project', '1001', { note: '' });
});
