import { act, render, screen } from '@testing-library/react';
import RequestCard from './RequestCard';

// Its packages are not in a format that these tests can load
jest.mock('./ChatMarkdown', () => () => null);

const REQUESTS = {
  permission: { requestId: 'a', kind: 'permission', name: 'Bash', input: 'npm test' },
  question: { requestId: 'b', kind: 'question', questions: [{ question: 'Which colour?', options: [{ label: 'Red' }] }] },
  plan: { requestId: 'c', kind: 'plan', plan: '' },
};
const card = (...requests) => <RequestCard requests={requests} isConnected onAnswer={() => {}} />;
// eslint-disable-next-line testing-library/no-node-access
const canAnswer = () => !screen.getByRole('button', { name: /once|Send|Approve/ }).closest('[inert]');
const passTime = milliseconds => act(() => jest.advanceTimersByTime(milliseconds));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test.each(['question', 'plan'])('a %s that takes the place of another request cannot be answered for 600 ms', kind => {
  const { rerender } = render(card(REQUESTS.permission, REQUESTS[kind]));
  expect(canAnswer()).toBe(true);
  rerender(card(REQUESTS[kind]));
  expect(canAnswer()).toBe(false);
  // The keyboard arrives here, so this part must not be inert
  expect(screen.getByRole('region', { name: 'Claude asks you' })).not.toHaveAttribute('inert');
  passTime(590);
  expect(canAnswer()).toBe(false);
  passTime(10);
  expect(canAnswer()).toBe(true);
});

test('the place can be empty for a moment before the next request comes', () => {
  const { rerender } = render(card(REQUESTS.question));
  rerender(card());
  passTime(200);
  rerender(card(REQUESTS.permission));
  expect(canAnswer()).toBe(false);
  passTime(600);
  expect(canAnswer()).toBe(true);
});
