// "Rank now": lets Claude score the tasks that have no ranking yet. Runs only after a click, because it uses the user's Claude limit.
const os = require('os');
const path = require('path');
const { changeJson, readJson } = require('./jsonFiles');
const { SYSTEM_PROMPT, ANSWER_SCHEMA, findItemsToRank, describeQuestion, checkAnswer, saveRankings } = require('./rankingModel');

const TASKS_PER_QUESTION = 10;
const ANSWER_TIMEOUT_MS = 5 * 60 * 1000;
const MODEL = 'sonnet';
const NOT_STARTED = { isRunning: false, startedAt: null, done: 0, total: 0, finishedAt: null, problem: null };

// The package is large, so it is loaded only when a ranking starts
const loadSdkQuery = async () => (await import('@anthropic-ai/claude-agent-sdk')).query;

// Without the variables of a Claude session that may have started this app, and without an API key, so that the normal login is used
function createEnvironment(secretNames) {
  const names = Object.keys(process.env).filter(name => !/^(CLAUDE|ANTHROPIC|AI_AGENT|MCP_|VSCODE)/i.test(name) && !secretNames.includes(name));
  return { ...Object.fromEntries(names.map(name => [name, process.env[name]])), TASK_STATUS_OFF: '1' };
}

// One question without tools, answered as JSON of `schema`. Also used by the Reviews page.
async function askClaude(query, question, secretNames, { model = MODEL, effort, systemPrompt = SYSTEM_PROMPT, schema = ANSWER_SCHEMA } = {}) {
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), ANSWER_TIMEOUT_MS);
  try {
    let result = null;
    const messages = query({
      prompt: question,
      options: {
        model, ...(effort && { effort }), systemPrompt, outputFormat: { type: 'json_schema', schema },
        tools: [], settingSources: [], skills: [], mcpServers: {}, strictMcpConfig: true, permissionMode: 'default', persistSession: false,
        cwd: os.tmpdir(), env: createEnvironment(secretNames), abortController
      }
    });
    for await (const message of messages) if (message.type === 'result') result = message;
    if (!result) throw new Error('Claude ended without an answer.');
    if (result.subtype !== 'success' || result.is_error) throw new Error((result.errors || []).join(' ') || result.result || result.subtype);
    return result.structured_output;
  } catch (error) {
    throw abortController.signal.aborted ? new Error('Claude did not answer within 5 minutes.') : error;
  } finally {
    clearTimeout(timeout);
  }
}

const listTasks = ids => ids.map(id => `#${id}`).join(', ');

// `getSources` returns what was last loaded from DevOps, and `getGroups` the tasks as they are on the page
function createRanker({ cockpitDir, getSources, getGroups, loadQuery = loadSdkQuery, broadcast = () => {} }) {
  const states = new Map();
  const stateOf = workspaceId => states.get(workspaceId) || NOT_STARTED;

  function update(workspaceId, change) {
    const state = { ...stateOf(workspaceId), ...change };
    states.set(workspaceId, state);
    const { isRunning, done, total, problem } = state;
    broadcast({ type: 'work-rank-progress', workspace: workspaceId, isRunning, done, total, problem });
  }

  async function rank(workspaceId) {
    const { config, openItems } = await getSources(workspaceId);
    const prioritiesFile = path.join(cockpitDir, workspaceId, 'priorities.json');
    const repoNames = config.repos.map(repo => repo.name);
    const allItems = findItemsToRank({ groups: await getGroups(workspaceId), openItems, priorities: readJson(prioritiesFile) || {} });
    update(workspaceId, { total: allItems.length });
    if (!allItems.length) return;

    const query = await loadQuery();
    const wrongIds = [];
    for (let start = 0; start < allItems.length; start += TASKS_PER_QUESTION) {
      const items = allItems.slice(start, start + TASKS_PER_QUESTION);
      // Read again for every question, because it must see the scores of the earlier ones
      const question = describeQuestion({ items, openItems, priorities: readJson(prioritiesFile) || {}, repoNames });
      const answer = checkAnswer(await askClaude(query, question, [config.devops.tokenEnvironmentVariable]), { items, openItems, repoNames });
      changeJson(prioritiesFile, priorities => {
        saveRankings(priorities, answer.rankings, items);
        if (answer.rankings.size) priorities.rankedAt = new Date().toISOString();
      });
      wrongIds.push(...answer.wrongIds);
      update(workspaceId, {
        done: start + items.length,
        problem: wrongIds.length ? `Claude's answers for these tasks could not be used, so they were not saved: ${listTasks(wrongIds)}.` : null
      });
    }
  }

  // A second start while one is running changes nothing
  function start(workspaceId) {
    if (stateOf(workspaceId).isRunning) return;
    update(workspaceId, { ...NOT_STARTED, isRunning: true, startedAt: new Date().toISOString() });
    rank(workspaceId)
      .catch(error => update(workspaceId, { problem: `The ranking stopped: ${error.message}` }))
      .finally(() => update(workspaceId, { isRunning: false, finishedAt: new Date().toISOString() }));
  }

  return { start, stateOf };
}

module.exports = { createRanker, askClaude, loadSdkQuery };
