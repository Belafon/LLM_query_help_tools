import { RUNNER_SOCKET_URL, startRunner } from './runnerApi';

const RECONNECT_MS = 1000;
// Claude writes many small pieces of text. The page draws them together.
const COLLECT_EVENTS_MS = 40;
const CONFIRM_PROMPT_MS = 30 * 1000;

const isProcessGone = state => state === 'failed' || state === 'interrupted';

/**
 * The connection to the runner for one session. It connects again by itself and loads the conversation again
 * whenever something may have been missed.
 *
 * Takes care that no prompt gets lost and none is sent twice. The runner confirms a prompt with a message that has
 * the same id. Until then the prompt is sent again after every reconnect; the runner ignores an id that it knows.
 * A prompt that stays without confirmation, or that Claude never read, comes back as a "promptUnconfirmed" event.
 * When the runner refuses a prompt, also one that it has confirmed before, its "error" event gets the "prompt".
 *
 * onEvents gets a list of events, onConnectionChange gets { isConnected, problem }.
 */
export function connectToSession({ sessionId, cwd, onEvents, onConnectionChange }) {
  const sentPrompts = new Map();
  const confirmedPrompts = new Map();
  let socket = null;
  let lastState = null;
  let isEnded = false;
  let reconnectTimer = null;
  let collected = [];
  let collectTimer = null;

  function send(message) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify({ sessionId, ...message }));
    return true;
  }

  const open = () => send({ type: 'open', cwd });

  // ---------- events ----------

  function deliverEvents() {
    clearTimeout(collectTimer);
    collectTimer = null;
    const events = collected;
    collected = [];
    if (events.length && !isEnded) onEvents(events);
  }

  function addEvent(event) {
    collected.push(event);
    if (!collectTimer) collectTimer = setTimeout(deliverEvents, COLLECT_EVENTS_MS);
  }

  function confirmPrompt(clientId) {
    const sent = sentPrompts.get(clientId);
    if (!sent) return;
    clearTimeout(sent.timer);
    sentPrompts.delete(clientId);
    confirmedPrompts.set(clientId, sent.prompt);
  }

  /** Returns the prompt, or undefined when it is not one of this page. */
  function forgetPrompt(clientId) {
    const sent = sentPrompts.get(clientId);
    const prompt = sent?.prompt || confirmedPrompts.get(clientId);
    clearTimeout(sent?.timer);
    sentPrompts.delete(clientId);
    confirmedPrompts.delete(clientId);
    return prompt;
  }

  /** A process that ended may have left prompts behind that Claude never read. They are not in the conversation then. */
  function findUnreadPrompts({ messages, hasOlder }) {
    const ids = new Set(messages.map(message => message.id));
    const isCovered = prompt => !hasOlder || messages[0]?.at < prompt.at;
    const unread = [...confirmedPrompts.values()].filter(prompt => !ids.has(prompt.clientId) && isCovered(prompt));
    confirmedPrompts.clear();
    return unread;
  }

  function handleMessages(event) {
    event.messages.forEach(message => confirmPrompt(message.id));
    if (isProcessGone(lastState?.state)) {
      findUnreadPrompts(event).forEach(prompt => addEvent({ type: 'promptUnconfirmed', prompt }));
    }
    sentPrompts.forEach(({ message }) => send(message));
  }

  function handleState(event) {
    const isFreeAgain = lastState?.openElsewhere && !event.openElsewhere;
    const hasJustFailed = event.state === 'failed' && lastState && lastState.state !== 'failed';
    lastState = event;
    if (event.state === 'idle') confirmedPrompts.clear();
    // The conversation may have continued in the terminal, or Claude ended in the middle of it
    if (isFreeAgain || hasJustFailed) open();
  }

  function handleEvent(event) {
    if (event.sessionId !== sessionId) return;
    if (event.type === 'error' && event.clientId) return addEvent({ ...event, prompt: forgetPrompt(event.clientId) });
    addEvent(event);
    if (event.type === 'state') handleState(event);
    else if (event.type === 'messages') handleMessages(event);
    else if (event.type === 'message') confirmPrompt(event.message.id);
  }

  // ---------- connection ----------

  async function connectAgain() {
    let problem = '';
    try {
      await startRunner();
    } catch (error) {
      problem = error.message;
    }
    if (isEnded) return;
    onConnectionChange({ isConnected: false, problem });
    reconnectTimer = setTimeout(connect, RECONNECT_MS);
  }

  function connect() {
    const connection = new WebSocket(RUNNER_SOCKET_URL);
    socket = connection;
    connection.onopen = () => {
      if (isEnded) return;
      onConnectionChange({ isConnected: true, problem: '' });
      open();
    };
    connection.onmessage = ({ data }) => {
      if (!isEnded) handleEvent(JSON.parse(data));
    };
    connection.onclose = () => {
      if (isEnded) return;
      deliverEvents();
      onConnectionChange({ isConnected: false, problem: '' });
      connectAgain();
    };
  }

  connect();

  return {
    send,
    reload: open,
    /** "prompt" is { clientId, text, images, at }. Returns false when there is no connection. */
    sendPrompt(prompt) {
      const { clientId, text, images } = prompt;
      const message = { type: 'prompt', clientId, text, images: images.map(({ mediaType, data }) => ({ mediaType, data })) };
      if (!send(message)) return false;
      const timer = setTimeout(() => {
        sentPrompts.delete(clientId);
        addEvent({ type: 'promptUnconfirmed', prompt });
      }, CONFIRM_PROMPT_MS);
      sentPrompts.set(clientId, { prompt, message, timer });
      return true;
    },
    end() {
      isEnded = true;
      clearTimeout(reconnectTimer);
      clearTimeout(collectTimer);
      sentPrompts.forEach(({ timer }) => clearTimeout(timer));
      socket.close();
    },
  };
}
