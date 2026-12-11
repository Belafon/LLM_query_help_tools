// Claude asks the user: may I use this tool, a question of its own, or the approval of a plan. All three arrive as tool calls.
const { describeTool, formatToolInput } = require('./pageMessages');
const { MODES } = require('./claudeOptions');
const UserError = require('./userError');

const KINDS = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };
const DEFAULT_REFUSAL = 'The user refused this.';

const WHERE_RULES_ARE_KEPT = {
  session: 'for this session',
  localSettings: 'saved for this folder',
  projectSettings: 'saved in the settings of this repo',
  userSettings: 'saved for all folders'
};

function describeSuggestion(suggestion) {
  const scope = WHERE_RULES_ARE_KEPT[suggestion.destination] || suggestion.destination;
  if (suggestion.type === 'setMode') return [`Mode ${suggestion.mode} (${scope})`];
  if (suggestion.type === 'addDirectories') return suggestion.directories.map(folder => `Files in ${folder} (${scope})`);
  return (suggestion.rules || []).map(({ toolName, ruleContent }) => `${ruleContent ? `${toolName}(${ruleContent})` : toolName} (${scope})`);
}

const offeredSuggestions = options => (options.suppressAlwaysAllowRule ? [] : options.suggestions || []);

// Nothing is shortened here: the user must see all of what is approved
function describeRequest(toolName, input, options) {
  const kind = KINDS[toolName] || 'permission';
  const request = {
    requestId: options.requestId || options.toolUseID,
    kind,
    at: new Date().toISOString(),
    toolUseId: options.toolUseID,
    name: toolName
  };
  if (kind === 'question') return { ...request, questions: input.questions };
  if (kind === 'plan') return { ...request, plan: input.plan || '' };
  return {
    ...request,
    title: options.title || describeTool(toolName, input),
    input: formatToolInput(input),
    reason: options.decisionReason || null,
    alwaysAllow: offeredSuggestions(options).flatMap(describeSuggestion),
    isFromSubagent: Boolean(options.agentID)
  };
}

function readAnswers(answers) {
  const isValid = answers && typeof answers === 'object' && Object.keys(answers).length > 0
    && Object.values(answers).every(answer => typeof answer === 'string');
  if (!isValid) throw new UserError('The answer to the question is missing.');
  return answers;
}

function toAllowed({ kind, input, suggestions }, answer) {
  if (kind === 'question') return { behavior: 'allow', updatedInput: { ...input, answers: readAnswers(answer.answers) } };
  if (kind === 'plan') {
    return { behavior: 'allow', ...(MODES.includes(answer.mode) && { updatedPermissions: [{ type: 'setMode', mode: answer.mode, destination: 'session' }] }) };
  }
  const isAlways = answer.decision === 'allowAlways' && suggestions.length > 0;
  return { behavior: 'allow', ...(isAlways && { updatedPermissions: suggestions }) };
}

function toPermissionResult(request, answer) {
  if (answer.decision === 'deny') {
    const reason = typeof answer.message === 'string' && answer.message.trim();
    return { behavior: 'deny', message: reason || DEFAULT_REFUSAL };
  }
  if (answer.decision === 'allow' || answer.decision === 'allowAlways') return toAllowed(request, answer);
  throw new UserError('This decision is not known.');
}

// The open requests of one session. They wait without a time limit, also when no page is connected.
function createRequests({ onRequest, onDone }) {
  const open = new Map();

  function settle(requestId, result) {
    const request = open.get(requestId);
    if (!request) return;
    open.delete(requestId);
    request.resolve(result);
    onDone(requestId);
  }

  function ask(toolName, input, options) {
    return new Promise(resolve => {
      const shown = describeRequest(toolName, input, options);
      open.set(shown.requestId, { shown, resolve, kind: shown.kind, input, suggestions: offeredSuggestions(options) });
      // Claude takes a question back when it is stopped
      options.signal.addEventListener('abort', () => settle(shown.requestId, { behavior: 'deny', message: 'Stopped.' }), { once: true });
      onRequest(shown);
    });
  }

  return {
    ask,
    answer: (requestId, answer) => {
      // Another window may have answered it already
      if (!open.has(requestId)) return onDone(requestId);
      return settle(requestId, toPermissionResult(open.get(requestId), answer));
    },
    refuseAll: () => [...open.keys()].forEach(requestId => settle(requestId, { behavior: 'deny', message: 'The session was closed.' })),
    list: () => [...open.values()].map(request => request.shown)
  };
}

module.exports = { createRequests, describeRequest, toPermissionResult };
