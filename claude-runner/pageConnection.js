// One WebSocket of the page. It shows one session at a time.
const { MODES, EFFORTS } = require('./claudeOptions');
const UserError = require('./userError');
const { isUuid } = require('./uuid');

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const isValidImage = image => image && IMAGE_TYPES.includes(image.mediaType) && typeof image.data === 'string' && image.data;

function checkPrompt({ text, clientId, images = [] }) {
  if (typeof text !== 'string' || !text.trim()) throw new UserError('The prompt is empty.');
  if (!isUuid(clientId)) throw new UserError('The prompt needs a clientId, which must be a UUID.');
  if (!Array.isArray(images) || !images.every(isValidImage)) throw new UserError('An image cannot be read. Use PNG, JPEG, GIF or WebP.');
  return { text, clientId, images };
}

function checkMode(mode) {
  if (!MODES.includes(mode)) throw new UserError('This mode is not known.');
  return mode;
}

function checkEffort(effort) {
  if (!EFFORTS.includes(effort)) throw new UserError('This effort is not known.');
  return effort;
}

const COMMANDS = {
  prompt: (session, message) => session.prompt(checkPrompt(message)),
  answer: (session, message) => session.answer(message.requestId, message),
  stop: session => session.stop(),
  mode: (session, message) => session.setMode(checkMode(message.mode)),
  effort: (session, message) => session.setEffort(checkEffort(message.effort)),
  close: session => session.close()
};

function connectPage(socket, { sessions, isAllowedFolder, log }) {
  let shown = null;
  let opening = Promise.resolve();

  const send = message => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const sendEvent = event => send({ sessionId: shown.id, ...event });

  function leave() {
    if (shown) shown.off('event', sendEvent);
    shown = null;
  }

  async function open({ sessionId, cwd }) {
    leave();
    const known = sessions.get(sessionId);
    if (!known && !await isAllowedFolder(cwd, { sessionId })) throw new UserError('This folder does not belong to a workspace.', 403);
    const session = sessions.open(sessionId, cwd);
    const { messages, hasOlder } = await session.readNewestMessages();
    // From here on nothing is awaited, so no live message gets lost between the history and the first event
    if (socket.readyState !== socket.OPEN) return;
    shown = session;
    sendEvent({ type: 'state', ...session.describe() });
    sendEvent({ type: 'messages', messages, hasOlder });
    session.requests.list().forEach(request => sendEvent({ type: 'request', ...request }));
    session.on('event', sendEvent);
    sessions.updateOpenElsewhere();
  }

  async function handle(message) {
    if (message.type === 'open') {
      opening = opening.catch(() => {}).then(() => open(message));
      return opening;
    }
    await opening.catch(() => {});
    if (!Object.hasOwn(COMMANDS, message.type)) throw new UserError('This message is not known.');
    if (!shown || shown.id !== message.sessionId) throw new UserError('Open the session first.');
    return COMMANDS[message.type](shown, message);
  }

  socket.on('message', async data => {
    let message = {};
    try {
      message = JSON.parse(data.toString()) || {};
      await handle(message);
    } catch (error) {
      const isExpected = error instanceof UserError;
      if (!isExpected) log(`Problem with "${message.type}": ${error.name} ${error.code || ''}`);
      send({
        sessionId: message.sessionId, type: 'error', clientId: message.clientId,
        message: isExpected ? error.message : `The runner could not do this: ${error.message}`
      });
    }
  });
  socket.on('close', leave);
  // Without a listener a broken connection would end the runner
  socket.on('error', leave);
}

module.exports = { connectPage };
