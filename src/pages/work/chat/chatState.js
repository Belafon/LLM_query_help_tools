/**
 * Everything that the page knows about one session. "session" has the fields of the runner's "state" event.
 * "prompts" are prompts of this page that are not part of the conversation yet, or not for certain. Their status:
 * "sending", "unconfirmed" (it is not certain that Claude got it) or "refused".
 */
export const createChat = unconfirmedPrompts => ({
  isLoaded: false,
  session: null,
  isStopping: false,
  messages: [],
  hasOlder: false,
  requests: [],
  prompts: unconfirmedPrompts,
  problem: '',
});

// The wanted message is nearly always one of the newest
const findMessageIndex = (messages, id) => messages.findLastIndex(message => message.id === id);

const withoutPrompts = (prompts, isGone) => (prompts.some(isGone) ? prompts.filter(prompt => !isGone(prompt)) : prompts);

function replaceMessages(chat, { messages, hasOlder }) {
  const ids = new Set(messages.map(message => message.id));
  const overlapAt = messages.length ? chat.messages.findIndex(message => message.id === messages[0].id) : -1;
  // The runner sends only the newest messages. Older ones that the user has already loaded stay.
  const hasMoreHere = overlapAt > 0;
  return {
    ...chat,
    isLoaded: true,
    messages: hasMoreHere ? [...chat.messages.slice(0, overlapAt), ...messages] : messages,
    hasOlder: hasMoreHere ? chat.hasOlder : hasOlder,
    // The runner sends the ones that are still open right after the messages
    requests: [],
    prompts: withoutPrompts(chat.prompts, prompt => ids.has(prompt.clientId)),
    problem: '',
  };
}

function replaceMessage(chat, { message }) {
  const index = findMessageIndex(chat.messages, message.id);
  return {
    ...chat,
    messages: index === -1 ? [...chat.messages, message] : chat.messages.with(index, message),
    prompts: withoutPrompts(chat.prompts, prompt => prompt.clientId === message.id),
  };
}

function addText(chat, { messageId, partIndex, text }) {
  const index = findMessageIndex(chat.messages, messageId);
  const message = index === -1
    ? { id: messageId, role: 'claude', at: new Date().toISOString(), parts: [] }
    : chat.messages[index];
  const parts = [...message.parts];
  parts[partIndex] = { type: 'text', text: (parts[partIndex]?.text || '') + text };
  const changed = { ...message, parts };
  return { ...chat, messages: index === -1 ? [...chat.messages, changed] : chat.messages.with(index, changed) };
}

function addRequest(chat, { sessionId, type, ...request }) {
  const isKnown = chat.requests.some(({ requestId }) => requestId === request.requestId);
  return {
    ...chat,
    requests: isKnown
      ? chat.requests.map(known => (known.requestId === request.requestId ? request : known))
      : [...chat.requests, request],
  };
}

/** "prompt" is a prompt of this page that was refused. Without it, the prompt was sent by another window. */
function showProblem(chat, { clientId, message, prompt }) {
  const refused = prompt || chat.prompts.find(known => known.clientId === clientId);
  if (clientId) return { ...(refused ? takeBack(chat, refused, 'refused') : chat), problem: message };
  return {
    ...chat,
    problem: message,
    isStopping: false,
    requests: chat.requests.map(request => ({ ...request, isAnswered: false })),
  };
}

/** The runner can have confirmed the prompt already, and then it is in the conversation. */
const takeBack = (chat, prompt, status) => ({
  ...chat,
  messages: chat.messages.filter(message => message.id !== prompt.clientId),
  prompts: [...chat.prompts.filter(({ clientId }) => clientId !== prompt.clientId), { ...prompt, status }],
});

const changes = {
  // ---------- events of the runner ----------
  state: (chat, { type, sessionId, ...session }) => ({ ...chat, session, isStopping: false }),
  messages: replaceMessages,
  message: replaceMessage,
  delta: addText,
  request: addRequest,
  requestDone: (chat, { requestId }) => ({
    ...chat, requests: chat.requests.filter(request => request.requestId !== requestId),
  }),
  error: showProblem,

  // ---------- events of this page ----------
  promptUnconfirmed: (chat, { prompt }) => takeBack(chat, prompt, 'unconfirmed'),
  promptSent: (chat, { prompt }) => ({ ...chat, problem: '', prompts: [...chat.prompts, { ...prompt, status: 'sending' }] }),
  promptForgotten: (chat, { clientId }) => ({
    ...chat, prompts: chat.prompts.filter(prompt => prompt.clientId !== clientId),
  }),
  requestAnswered: (chat, { requestId }) => ({
    ...chat,
    problem: '',
    requests: chat.requests.map(request => (request.requestId === requestId ? { ...request, isAnswered: true } : request)),
  }),
  stopSent: chat => ({ ...chat, isStopping: true }),
  olderMessagesLoaded: (chat, { messages, hasOlder, before }) => (
    // Meanwhile the conversation may have been replaced
    chat.messages[0]?.id === before ? { ...chat, messages: [...messages, ...chat.messages], hasOlder } : chat
  ),
  problemHidden: chat => ({ ...chat, problem: '' }),
};

/** Applies a list of events in their order. Unknown ones, for example of a newer runner, change nothing. */
export function applyEvents(chat, events) {
  return events.reduce((current, event) => (
    Object.hasOwn(changes, event.type) ? changes[event.type](current, event) : current
  ), chat);
}
