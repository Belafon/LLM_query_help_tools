import { act, fireEvent, render, screen } from '@testing-library/react';
import { ChatMarks, SessionMark, SessionNewsProvider, useMarkSessionSeen } from './sessionNews';
import { fetchSessionStates } from './workApi';

jest.mock('./workApi', () => ({ fetchSessionStates: jest.fn() }));
jest.mock('react-router-dom', () => ({ Link: ({ to, children, ...props }) => <a href={to} {...props}>{children}</a> }), { virtual: true });

const START = Date.parse('2026-01-01T10:00:00.000Z');
const minute = number => new Date(START + number * 60000).toISOString();
const OpenChat = ({ id }) => { useMarkSessionSeen(id); return null; };
const nextAnswer = async states => {
  fetchSessionStates.mockResolvedValue(states);
  await act(async () => { jest.advanceTimersByTime(10000); });
};
const show = async children => {
  render(<SessionNewsProvider workspace="ws">{children}</SessionNewsProvider>);
  await act(async () => {});
};

beforeEach(() => {
  localStorage.clear();
  jest.useFakeTimers('modern');
  jest.setSystemTime(START);
  fetchSessionStates.mockResolvedValue({ one: { state: 'finished', at: minute(-5), title: 'One' } });
});
afterEach(() => jest.useRealTimers());

test('only what happens after the first use is marked, and a click on the session removes both marks', async () => {
  await show(<><ChatMarks sessionIds={['one', 'two']} pathTo={id => `/chat/${id}`} /><SessionMark id="one" /></>);
  expect(screen.queryByText('Chat finished')).toBeNull();

  await nextAnswer({ one: { state: 'working', at: minute(1) } });
  expect(screen.queryByRole('link')).toBeNull();
  await nextAnswer({ one: { state: 'finished', at: minute(2), title: 'One' }, two: { state: 'waiting', at: minute(2), title: 'Two' } });
  expect(screen.getByText('Chat finished')).toHaveAttribute('href', '/chat/one');
  expect(screen.getByText('Chat waits for you')).toHaveAttribute('href', '/chat/two');

  fireEvent.click(screen.getByRole('button', { name: /Finished/ }));
  expect(screen.queryByText('Chat finished')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText('Chat waits for you')).toBeInTheDocument();

  await nextAnswer({ one: { state: 'finished', at: minute(3), title: 'One' }, two: { state: 'finished', at: minute(3), title: 'Two' } });
  expect(screen.getByText('2 chats finished')).toBeInTheDocument();
});

test('an open chat is never marked', async () => {
  await show(<><OpenChat id="one" /><ChatMarks sessionIds={['one', 'two']} /></>);
  await nextAnswer({ one: { state: 'finished', at: minute(1) }, two: { state: 'stopped', at: minute(1) } });
  expect(screen.queryByText('Chat finished')).toBeNull();
  expect(screen.getByText('Chat stopped')).toBeInTheDocument();
});

test('a chat that finishes in a hidden window stays marked until the window is visible', async () => {
  await show(<><OpenChat id="one" /><ChatMarks sessionIds={['one']} /></>);
  const visibility = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await nextAnswer({ one: { state: 'finished', at: minute(1) } });
  expect(JSON.parse(localStorage.getItem('work.seenSessions.ws')).seen).toEqual({});
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(JSON.parse(localStorage.getItem('work.seenSessions.ws')).seen).toEqual({ one: minute(1) });
  visibility.mockRestore();
});

test('without a workspace nothing is asked or marked, and a workspace that comes later starts the marks', async () => {
  const children = <><OpenChat id="one" /><ChatMarks sessionIds={['one', 'two']} /></>;
  const { rerender } = render(<SessionNewsProvider workspace={null}>{children}</SessionNewsProvider>);
  await act(async () => { jest.advanceTimersByTime(20000); });
  expect(fetchSessionStates).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);

  rerender(<SessionNewsProvider workspace="ws">{children}</SessionNewsProvider>);
  await act(async () => {});
  expect(fetchSessionStates).toHaveBeenCalledWith('ws');
  await nextAnswer({ two: { state: 'waiting', at: minute(1), title: 'Two' } });
  expect(screen.getByText('Chat waits for you')).toBeInTheDocument();
});
