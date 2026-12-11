import { applyEvents, createChat } from './chatState';
import { connectToSession } from './runnerConnection';

/** A runner that is always connected. "receive" gives the page one event. */
class FakeSocket {
  static OPEN = 1;

  readyState = 1;

  constructor() {
    FakeSocket.last = this;
  }

  send() {}

  close() {}

  receive(event) {
    this.onmessage({ data: JSON.stringify({ sessionId: 's', ...event }) });
  }
}

test('a prompt that still waited when the session was closed comes back with its pictures', () => {
  jest.useFakeTimers();
  const originalSocket = window.WebSocket;
  window.WebSocket = FakeSocket;
  let chat = createChat([]);
  const addEvents = events => { chat = applyEvents(chat, events); };
  const connection = connectToSession({ sessionId: 's', cwd: 'C:/App', onEvents: addEvents, onConnectionChange: () => {} });
  const prompt = { clientId: 'p', text: 'Next step', images: [{ mediaType: 'image/png', data: 'AAAA' }], at: '2026-01-01T10:00:00.000Z' };
  addEvents([{ type: 'promptSent', prompt }]);
  connection.sendPrompt(prompt);

  FakeSocket.last.receive({ type: 'message', message: { id: 'p', role: 'user', at: prompt.at, parts: [] } });
  jest.advanceTimersByTime(100);
  expect([chat.messages.length, chat.prompts.length]).toEqual([1, 0]);

  FakeSocket.last.receive({ type: 'error', clientId: 'p', message: 'Not sent.' });
  FakeSocket.last.receive({ type: 'state', state: 'idle' });
  jest.advanceTimersByTime(100);
  expect(chat.messages).toEqual([]);
  expect(chat.prompts).toEqual([{ ...prompt, status: 'refused' }]);
  expect(chat.problem).toBe('Not sent.');

  connection.end();
  window.WebSocket = originalSocket;
  jest.useRealTimers();
});
