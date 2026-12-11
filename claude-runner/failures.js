// Says in plain words why Claude could not answer
const { cutTo } = require('./pageMessages');

const LOGIN_PROBLEM = 'Claude is not logged in. Type "claude" in a terminal, then /login, and send the prompt again.';
const MAX_DETAIL = 300;

const PLAIN_WORDS = {
  authentication_failed: () => LOGIN_PROBLEM,
  oauth_org_not_allowed: () => LOGIN_PROBLEM,
  billing_error: detail => `There is a problem with the payment of the Claude account. ${detail}`,
  rate_limit: detail => `The usage limit of Claude is reached. ${detail}`,
  model_not_found: detail => `This model is not available. ${detail}`,
  overloaded: () => 'Claude is overloaded right now. Try again in a few minutes.'
};

const textOf = content => (Array.isArray(content) ? content.map(block => block.text || '').join(' ').trim() : '');

// `message` is an answer that Claude Code wrote instead of the model
function describeFailedAnswer({ error, message }) {
  const detail = cutTo(textOf(message.content), MAX_DETAIL);
  const describe = PLAIN_WORDS[error] || (() => detail || 'Claude could not answer.');
  return describe(detail).trim();
}

const isLoginProblem = message => message.error === 'authentication_failed' || message.error === 'oauth_org_not_allowed';

// A turn that the user stopped also ends with an error
function describeFailedResult(result) {
  const wasStopped = /^aborted_/.test(result.terminal_reason || '');
  if (!result.is_error || wasStopped) return null;
  return cutTo(result.result || (result.errors || []).join(' ') || 'Claude could not answer.', MAX_DETAIL);
}

const describeLostProcess = error => `Claude ended unexpectedly. Send a prompt to continue.${error ? ` (${cutTo(error.message.split('\n')[0], MAX_DETAIL)})` : ''}`;

module.exports = { describeFailedAnswer, describeFailedResult, describeLostProcess, isLoginProblem };
