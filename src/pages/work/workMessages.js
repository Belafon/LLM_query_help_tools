import { WEBSOCKET_URL } from '../../config/backend';

const RECONNECT_MS = 3000;
const CLOSE_UNUSED_AFTER_MS = 1000;

const listeners = new Set();
let socket = null;
let reconnectTimer = null;
let wasConnected = false;

const tellListeners = message => listeners.forEach(listener => listener(message));

function readMessage(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function connect() {
  const connection = new WebSocket(WEBSOCKET_URL);
  socket = connection;
  connection.onopen = () => {
    if (wasConnected) tellListeners({ type: 'reconnected' });
    wasConnected = true;
  };
  connection.onmessage = event => tellListeners(readMessage(event.data));
  connection.onclose = () => {
    if (socket === connection) reconnectTimer = setTimeout(connect, RECONNECT_MS);
  };
}

function closeIfUnused() {
  if (listeners.size > 0 || !socket) return;
  clearTimeout(reconnectTimer);
  const connection = socket;
  socket = null;
  wasConnected = false;
  connection.close();
}

/**
 * Listens to the messages of the backend for one workspace. All listeners share one connection.
 * "reconnected" tells that messages may have been missed. Returns the function that stops listening.
 */
export function listenToWorkMessages(workspace, onMessage) {
  const listener = message => {
    if (message.type === 'reconnected' || message.workspace === workspace) onMessage(message);
  };
  listeners.add(listener);
  if (!socket) connect();
  return () => {
    listeners.delete(listener);
    // The next page usually listens right away and can use the same connection.
    setTimeout(closeIfUnused, CLOSE_UNUSED_AFTER_MS);
  };
}
