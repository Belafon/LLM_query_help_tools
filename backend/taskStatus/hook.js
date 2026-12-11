// Claude Code runs this file for its hooks. It must never disturb a session:
// any problem ends without output and with exit code 0. The imports are inside the try for the same reason.
const fs = require('fs');
const path = require('path');

const MAX_LOG_BYTES = 64 * 1024;

// Without the error's message: for damaged JSON it quotes the text, and that can be the user's prompt
function logError(error, event) {
  const logFile = path.join(require('./workspaces').cockpitDir(), 'hook-errors.log');
  const places = String(error.stack).split('\n').filter(line => /^\s+at /.test(line)).slice(0, 3).map(line => line.trim());
  const entry = { at: new Date().toISOString(), event, error: error.code || error.name, file: error.path, places };
  const currentLog = fs.statSync(logFile, { throwIfNoEntry: false });
  if (currentLog && currentLog.size > MAX_LOG_BYTES) fs.rmSync(logFile);
  fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
}

function main() {
  let event = null;
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    event = input.hook_event_name;
    const additionalContext = require('./hookAnswers').answerHook(input);
    if (additionalContext) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }));
  } catch (error) {
    try { logError(error, event); } catch { /* A full disk must not disturb the session either */ }
  }
}

if (process.env.TASK_STATUS_OFF !== '1') main();
