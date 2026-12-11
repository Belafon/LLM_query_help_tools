// Starts the runner of the Claude sessions (claude-runner/) when it is not running. It keeps running when the backend ends.
const path = require('path');
const { spawn } = require('child_process');

const HEALTH_URL = 'http://127.0.0.1:3457/health';
const LAUNCHER = path.join(__dirname, '..', '..', 'claude-runner', 'launch.js');
const HEALTH_TIMEOUT_MS = 2000;
const START_TIMEOUT_MS = 15000;
const CHECK_EVERY_MS = 250;

async function isRunnerHealthy(healthUrl) {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return response.ok && (await response.json()).ok === true;
  } catch {
    return false;
  }
}

function launchRunner() {
  spawn(process.execPath, [LAUNCHER], { detached: true, windowsHide: true, stdio: 'ignore' }).unref();
}

function createRunnerStarter({ healthUrl = HEALTH_URL, launch = launchRunner, timeoutMs = START_TIMEOUT_MS } = {}) {
  let starting = null;

  async function start() {
    if (await isRunnerHealthy(healthUrl)) return true;
    launch();
    const giveUpAt = Date.now() + timeoutMs;
    while (Date.now() < giveUpAt) {
      await new Promise(resolve => { setTimeout(resolve, CHECK_EVERY_MS); });
      if (await isRunnerHealthy(healthUrl)) return true;
    }
    return false;
  }

  // Resolves to true when the runner answers. Several calls at once start it only once.
  return function ensureRunner() {
    starting = starting || start().finally(() => { starting = null; });
    return starting;
  };
}

module.exports = { ensureRunner: createRunnerStarter(), createRunnerStarter };
