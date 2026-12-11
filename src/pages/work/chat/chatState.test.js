import { applyEvents, createChat } from './chatState';
import { describeRule } from './chatTexts';

const message = (id, text) => ({ id, role: 'claude', at: '2026-01-01T10:00:00.000Z', parts: [{ type: 'text', text }] });
const textsOf = chat => chat.messages.map(({ parts }) => parts.map(part => part.text).join('|'));
const apply = (...events) => applyEvents(createChat([]), events);

test('adds pieces of text and replaces them with the complete message', () => {
  const chat = apply(
    { type: 'messages', messages: [message('a', 'First')], hasOlder: false },
    { type: 'delta', messageId: 'b', partIndex: 0, text: 'Good ' },
    { type: 'delta', messageId: 'b', partIndex: 0, text: 'mor' },
  );
  expect(textsOf(chat)).toEqual(['First', 'Good mor']);
  expect(textsOf(applyEvents(chat, [{ type: 'message', message: message('b', 'Good morning') }]))).toEqual(['First', 'Good morning']);
});

test('keeps the older messages that were loaded when the conversation is sent again', () => {
  const chat = apply(
    { type: 'messages', messages: [message('c', 'C'), message('d', 'D')], hasOlder: true },
    { type: 'olderMessagesLoaded', before: 'c', messages: [message('a', 'A'), message('b', 'B')], hasOlder: false },
    { type: 'messages', messages: [message('d', 'D, longer'), message('e', 'E')], hasOlder: true },
  );
  expect(textsOf(chat)).toEqual(['A', 'B', 'C', 'D, longer', 'E']);
  expect(chat.hasOlder).toBe(false);
});

test('a prompt waits until the runner confirms or refuses it', () => {
  const prompt = { clientId: 'p', text: 'Hello', images: [], at: '2026-01-01T10:00:00.000Z' };
  const sent = apply({ type: 'promptSent', prompt });
  expect(sent.prompts[0].status).toBe('sending');
  expect(applyEvents(sent, [{ type: 'message', message: message('p', 'Hello') }]).prompts).toEqual([]);
  const refused = applyEvents(sent, [{ type: 'error', clientId: 'p', message: 'Not possible.' }]);
  expect([refused.prompts[0].status, refused.problem]).toEqual(['refused', 'Not possible.']);
});

test.each([
  ['Bash(npm test:*) (saved for this folder)', 'Commands that start with "npm test" (saved for this folder)'],
  ['Bash(git status) (for this session)', 'Exactly the command "git status" (for this session)'],
  ['Bash(git * --force) (for this session)', 'Bash(git * --force) (for this session)'],
  ['Mode acceptEdits (for this session)', 'Everything that the mode "Change files freely" allows (for this session)'],
  ['Read(C:/app/**) (saved for all folders)', 'Read(C:/app/**) (saved for all folders)'],
])('describes the rule %s', (rule, description) => {
  expect(describeRule(rule)).toBe(description);
});
