// How the runner starts Claude
const fs = require('fs');

const MODES = ['default', 'acceptEdits', 'plan', 'auto'];

// Variables that a Claude session, VS Code or npm set for their own children. An API key would also replace the user's login.
const FOREIGN_VARIABLE = /^(CLAUDE|ANTHROPIC|AI_AGENT|MCP_|VSCODE|npm_)/i;

function cleanEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !FOREIGN_VARIABLE.test(name)));
}

const USUAL_MODE = 'auto';

function readDefaultMode(settingsFile) {
  try {
    const { permissions = {} } = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    return MODES.includes(permissions.defaultMode) ? permissions.defaultMode : USUAL_MODE;
  } catch {
    return USUAL_MODE;
  }
}

// `session` is what the session was started with. A different list of folders would change the beginning of the
// conversation, and Claude would have to read all of it again without the cache.
function buildOptions({ sessionId, isResumed, session, canUseTool }) {
  return {
    cwd: session.cwd,
    // Claude continues a session with the model of its last answer. The transcript does not have the exact name that was asked for.
    ...(isResumed ? { resume: sessionId } : { sessionId, ...(session.model && { model: session.model }) }),
    ...(session.title && { title: session.title }),
    ...(session.additionalDirectories && { additionalDirectories: session.additionalDirectories }),
    permissionMode: session.mode,
    canUseTool,
    env: cleanEnvironment(),
    includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    settingSources: ['user', 'project', 'local'],
    settings: { idleCompaction: false }
  };
}

module.exports = { MODES, buildOptions, cleanEnvironment, readDefaultMode };
