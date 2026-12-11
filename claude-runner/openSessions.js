// Which Claude sessions are open on this PC, in a terminal, VS Code or anywhere else
const { execFile } = require('child_process');
const { parseAgents } = require('../backend/work/claudeSessions');
const { cleanEnvironment } = require('./claudeOptions');

const TIMEOUT_MS = 5000;

// Returns a map by session id, or null when Claude did not answer
function listOpenSessions() {
  return new Promise(resolve => {
    execFile('claude', ['agents', '--json'], { timeout: TIMEOUT_MS, windowsHide: true, env: cleanEnvironment() }, (error, output) => {
      try {
        resolve(error ? null : parseAgents(output));
      } catch {
        resolve(null);
      }
    });
  });
}

module.exports = { listOpenSessions };
