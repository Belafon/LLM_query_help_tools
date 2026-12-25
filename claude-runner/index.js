// The runner: keeps Claude sessions running for the chat on the page, independent of the backend and the page.
// The backend starts it through launch.js when it is not running.
const os = require('os');
const path = require('path');
const { loadClaudeQuery } = require('./packages');
const { startServer } = require('./server');
const { listOpenSessions } = require('./openSessions');
const { readDefaultMode, readEffortSettings } = require('./claudeOptions');

const PORT = 3457;
const IDLE_MS = 10 * 60 * 1000;
const COCKPIT_DIR = path.join(__dirname, '..', 'user_data', 'cockpit');
// The same folder as Claude Code and the backend use
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

// Never log texts of prompts or answers
const log = text => console.log(`${new Date().toISOString()} ${text}`);

async function main() {
  const query = await loadClaudeQuery();
  await startServer({
    port: PORT,
    cockpitDir: COCKPIT_DIR,
    file: path.join(COCKPIT_DIR, 'runner-sessions.json'),
    projectsDir: path.join(CLAUDE_DIR, 'projects'),
    readDefaultMode: () => readDefaultMode(path.join(CLAUDE_DIR, 'settings.json')),
    readEffortSettings: () => readEffortSettings(path.join(CLAUDE_DIR, 'settings.json')),
    idleMs: IDLE_MS,
    query,
    listOpenSessions,
    log
  });
  log(`Runner started, process ${process.pid}`);
}

// A problem in one session must not end the others
process.on('unhandledRejection', error => log(`Unexpected problem: ${error && error.name} ${(error && error.code) || ''}`));

main().catch(error => {
  // Another runner is already there
  if (error.code === 'EADDRINUSE') process.exit(0);
  log(`The runner cannot start: ${error.stack}`);
  process.exit(1);
});
