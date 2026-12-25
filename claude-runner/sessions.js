// All sessions that the runner knows, and the file that keeps them when the runner ends
const fs = require('fs');
const { randomUUID } = require('crypto');
const Session = require('./session');
const UserError = require('./userError');
const { isUuid } = require('./uuid');

function readSavedSessions(file, log) {
  try {
    return Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).sessions);
  } catch (error) {
    if (error.code !== 'ENOENT') log(`The list of sessions cannot be read: ${error.message}`);
    return [];
  }
}

// `services` are { query, listOpenSessions, projectsDir, readDefaultMode, readEffortSettings, extraOptions, idleMs, log }
function createSessions({ file, ...services }) {
  const sessions = new Map();

  // The other ones were only looked at
  const usedSessions = () => [...sessions.values()].filter(session => session.saved.clientIds.length > 0);

  function save() {
    const content = { sessions: Object.fromEntries(usedSessions().map(session => [session.id, session.saved])) };
    try {
      // A half-written file would lose all sessions
      fs.writeFileSync(`${file}.new`, JSON.stringify(content, null, 2));
      fs.renameSync(`${file}.new`, file);
    } catch (error) {
      services.log(`The list of sessions cannot be saved: ${error.message}`);
    }
  }

  function addSession(id, saved) {
    const session = new Session(id, saved, { ...services, save });
    // More than ten windows may show the same session
    session.setMaxListeners(0);
    sessions.set(id, session);
    return session;
  }

  const toSaved = values => ({ mode: services.readDefaultMode(), isWorking: false, isInterrupted: false, clientIds: [], ...values });

  // Only a runner that was killed leaves a session as working
  for (const [id, saved] of readSavedSessions(file, services.log)) {
    addSession(id, { ...saved, isInterrupted: saved.isInterrupted || saved.isWorking, isWorking: false });
  }

  function open(id, cwd) {
    if (!isUuid(id)) throw new UserError('This is not the id of a session.');
    return sessions.get(id) || addSession(id, toSaved({ cwd }));
  }

  // A second click sends the same `clientId` and gets the session of the first one
  async function create({ prompt, clientId = randomUUID(), ...values }) {
    const started = usedSessions().find(session => session.saved.clientIds.includes(clientId));
    if (started) {
      await started.processStart;
      return started;
    }
    const given = Object.fromEntries(Object.entries(values).filter(([, value]) => value));
    const session = addSession(randomUUID(), toSaved({ ...given, isStartedHere: true }));
    await session.prompt({ text: prompt, clientId });
    return session;
  }

  // Finds out when the user closes a session in the terminal, so that its chat can be used here, and when the user
  // opens one there while its process still runs here, also when no page shows it
  async function updateOpenElsewhere() {
    const watched = [...sessions.values()].filter(session => session.listenerCount('event') > 0 || session.process);
    if (!watched.length) return;
    const checkedAt = Date.now();
    const openSessions = await services.listOpenSessions();
    if (openSessions) watched.forEach(session => session.updateOpenElsewhere(openSessions, checkedAt));
  }

  return {
    open,
    create,
    updateOpenElsewhere,
    get: id => sessions.get(id),
    list: () => usedSessions().map(session => ({ id: session.id, cwd: session.saved.cwd, ...session.describe() })),
    countRunning: () => [...sessions.values()].filter(session => session.process).length,
    closeAll: () => Promise.all([...sessions.values()].map(session => session.close()))
  };
}

module.exports = { createSessions };
