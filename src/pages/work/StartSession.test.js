import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StartSession from './StartSession';
import { fetchSessionStart, startSession } from './workApi';

jest.mock('./workApi', () => ({ fetchSessionStart: jest.fn(), startSession: jest.fn() }));
jest.mock('./WorkActions', () => ({ useWork: () => ({ workspace: 'project', openDialog: () => {} }) }));

const infoFor = desktop => ({
  choices: [{ id: 'full', title: 'Full flow', explanation: '', isPreselected: true, prompt: `Test database: Test${desktop}` }],
  desktop, folder: `C:/App${desktop}`, skills: [], mode: 'auto',
});
const promptField = () => screen.getByLabelText('Prompt for Claude, you can change it');

test('after the task moved, a changed prompt is not started on the new desktop, but can be copied', async () => {
  Object.defineProperty(window, 'crypto', { value: { randomUUID: () => 'id' }, configurable: true });
  fetchSessionStart.mockResolvedValueOnce(infoFor(3)).mockResolvedValue(infoFor(4));
  startSession.mockRejectedValueOnce(Object.assign(new Error('The task is on another desktop now.'), { isConflict: true }));
  startSession.mockResolvedValue({ sessionId: 'session-1', title: 'One' });
  const onStarted = jest.fn();
  render(<StartSession task={{ key: '1', title: 'One' }} preset={{ subtask: '' }} onTouch={() => {}} onStarted={onStarted} onShowStarted={() => {}} />);

  await waitFor(promptField);
  fireEvent.change(promptField(), { target: { value: 'Use Test3 and hurry' } });
  fireEvent.click(screen.getByText('Start Claude'));
  await waitFor(() => expect(promptField()).toHaveValue('Test database: Test4'));
  expect(startSession.mock.calls[0][2]).toMatchObject({ desktop: 3, prompt: 'Use Test3 and hurry' });
  expect(screen.getByRole('alert')).toHaveTextContent('The task is on another desktop now.');
  expect(screen.getByLabelText('Your text for desktop 3, to copy from')).toHaveValue('Use Test3 and hurry');

  fireEvent.click(screen.getByText('Start Claude'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  expect(startSession.mock.calls[1][2]).toMatchObject({ model: 'claude-opus-5-6', desktop: 4, prompt: 'Test database: Test4', choice: 'full' });
  expect(sessionStorage.getItem('workChat.startPrompts.project.1..full')).toBe('{}');
});
