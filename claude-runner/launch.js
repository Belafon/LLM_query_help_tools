// Starts the runner and ends at once. Stopping the app with "taskkill /T" stops all children of the backend and their
// children. The runner is not found that way, because the process that started it no longer exists.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const LOG_FILE = path.join(__dirname, '..', 'user_data', 'cockpit', 'runner.log');
const MAX_LOG_BYTES = 1024 * 1024;

function openLog() {
  const isTooLarge = fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES;
  return fs.openSync(LOG_FILE, isTooLarge ? 'w' : 'a');
}

const log = openLog();
spawn(process.execPath, [path.join(__dirname, 'index.js')], {
  detached: true, windowsHide: true, stdio: ['ignore', log, log], cwd: __dirname
}).unref();
