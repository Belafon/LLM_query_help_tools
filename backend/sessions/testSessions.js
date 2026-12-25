// Helpers for the tests of the Sessions page: temporary folders, sessions as the transcript reader returns them,
// and a fake Claude that the test controls. Nothing here talks to the real Claude.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function createTempDir(test, prefix = 'sessions-') {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  test.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

const at = (day, hour = 10) => `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;

// What createSessionSource returns for one session
function fakeSession(id, { title = `Session ${id}`, day = 1, cwd = path.join(os.tmpdir(), 'Api'), ...extra } = {}) {
  return {
    id, filePath: path.join(os.tmpdir(), `${id}.jsonl`), cwd, title, prompts: [`Please work on ${title}`],
    startedAt: at(day, 9), lastActivityAt: at(day, 10), titleNumbers: [], firstPromptNumbers: [], pullRequestNumbers: [],
    textCount: 0, numberCounts: new Map(), worktrees: [], createdBranches: [], workFolders: [], tokens: 1000,
    lastAnswer: 'Done.', lastQuestion: 'Go on', isTurnFinished: true, isOpen: false, isWorking: false, isWaiting: false,
    ...extra
  };
}

// `respond({ prompt, systemPrompt, schema, model, effort })` returns the structured answer, or a promise of it
function createFakeClaude(respond) {
  const questions = [];
  const query = ({ prompt, options }) => {
    const question = { prompt, systemPrompt: options.systemPrompt, schema: options.outputFormat && options.outputFormat.schema, model: options.model, effort: options.effort, tools: options.tools };
    questions.push(question);
    return (async function* answers() {
      yield { type: 'result', subtype: 'success', is_error: false, structured_output: await respond(question) };
    })();
  };
  return { questions, loadQuery: async () => query };
}

// The full ids of the sessions that a placement question asks about
const askedIds = prompt => [...prompt.matchAll(/^Session (\S+)$/gm)].map(match => match[1]);

async function waitFor(check, description = 'the condition') {
  for (let tries = 0; tries < 500 && !check(); tries += 1) await new Promise(resolve => { setTimeout(resolve, 10); });
  assert.ok(check(), `waited too long for ${description}`);
}

function writeWorkspace(cockpitDir, id, { config = {}, tasks = {}, links = null } = {}) {
  const folder = path.join(cockpitDir, id);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'workspace.json'), JSON.stringify({ name: id, repos: [], desktops: [], ...config }));
  fs.writeFileSync(path.join(folder, 'tasks.json'), JSON.stringify({ tasks }));
  if (links) fs.writeFileSync(path.join(folder, 'session-links.json'), JSON.stringify(links));
  return folder;
}

module.exports = { createTempDir, at, fakeSession, createFakeClaude, askedIds, waitFor, writeWorkspace };
