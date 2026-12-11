// The runner has no packages of its own. It uses the ones of the backend.
const path = require('path');
const { createRequire } = require('module');
const { pathToFileURL } = require('url');
const { withProcessId } = require('./claudeProcess');

const requireFromBackend = createRequire(path.join(__dirname, '..', 'backend', 'package.json'));

async function loadClaudeQuery() {
  const { query } = await import(pathToFileURL(requireFromBackend.resolve('@anthropic-ai/claude-agent-sdk')));
  return withProcessId(query);
}

module.exports = {
  express: requireFromBackend('express'),
  cors: requireFromBackend('cors'),
  WebSocket: requireFromBackend('ws'),
  loadClaudeQuery
};
