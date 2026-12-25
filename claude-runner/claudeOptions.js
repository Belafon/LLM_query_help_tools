// How the runner starts Claude
const fs = require('fs');

const MODES = ['default', 'acceptEdits', 'plan', 'auto'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// What the user wants for every session that the runner starts, unless the page chose another model
const DEFAULT_MODEL = 'claude-opus-5-6';
// The effort of this model in sessions started here, also when the settings of Claude Code have another one for a terminal
const START_EFFORTS = { [DEFAULT_MODEL]: 'xhigh' };
// Only when the settings of Claude Code have no effort
const USUAL_EFFORT = 'xhigh';

// Variables that a Claude session, VS Code or npm set for their own children. An API key would also replace the user's login.
const FOREIGN_VARIABLE = /^(CLAUDE|ANTHROPIC|AI_AGENT|MCP_|VSCODE|npm_)/i;

function cleanEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([name]) => !FOREIGN_VARIABLE.test(name)));
}

const USUAL_MODE = 'auto';

function readSettings(settingsFile) {
  try {
    return JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {};
  } catch {
    return {};
  }
}

function readDefaultMode(settingsFile) {
  const { permissions = {} } = readSettings(settingsFile);
  return MODES.includes(permissions.defaultMode) ? permissions.defaultMode : USUAL_MODE;
}

// The efforts of Claude Code's settings: the general one, and the ones of single models in "modelSettings"
function readEffortSettings(settingsFile) {
  const { effortLevel, modelSettings } = readSettings(settingsFile);
  const byModel = Object.entries(modelSettings || {})
    .filter(([, settings]) => EFFORTS.includes(settings?.effortLevel))
    .map(([model, settings]) => [model, settings.effortLevel]);
  return { effort: EFFORTS.includes(effortLevel) ? effortLevel : USUAL_EFFORT, byModel: Object.fromEntries(byModel) };
}

// The efforts for sessions that are started here. Sessions from a terminal keep the ones of Claude Code.
const withStartEfforts = ({ effort, byModel }) => ({ effort, byModel: { ...byModel, ...START_EFFORTS } });

// The same choice as Claude Code makes: the effort of the model, else the general one
const defaultEffortOf = ({ effort, byModel }, model) => byModel[model] || effort;

// `session` is what the session was started with. A different list of folders would change the beginning of the
// conversation, and Claude would have to read all of it again without the cache.
// `effort` is the one of the session, else the default for its model.
function buildOptions({ sessionId, isResumed, session, effort, canUseTool }) {
  return {
    cwd: session.cwd,
    // Claude continues a session with the model of its last answer. The transcript does not have the exact name that was asked for.
    ...(isResumed ? { resume: sessionId } : { sessionId, model: session.model || DEFAULT_MODEL }),
    ...(session.title && { title: session.title }),
    ...(session.additionalDirectories && { additionalDirectories: session.additionalDirectories }),
    permissionMode: session.mode,
    canUseTool,
    env: cleanEnvironment(),
    includePartialMessages: true,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    settingSources: ['user', 'project', 'local'],
    // The tools of Claude in Chrome. Claude Code turns them on by itself only in a terminal, here only with --chrome.
    extraArgs: { chrome: null },
    // The same layer that a change during the session uses, so neither one hides the other.
    // "max" runs as "high" on a model without it.
    settings: { idleCompaction: false, effortLevel: effort }
  };
}

module.exports = {
  MODES, EFFORTS, DEFAULT_MODEL, buildOptions, cleanEnvironment, defaultEffortOf, readDefaultMode, readEffortSettings, withStartEfforts
};
