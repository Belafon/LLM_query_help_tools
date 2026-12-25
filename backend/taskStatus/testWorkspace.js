// Helpers for the tests: a temporary cockpit with invented tasks, and the scripts run as real processes.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const SESSION = '11111111-2222-3333-4444-555555555555';

function writeJson(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(content));
}

function createCockpit(test, taskSettings = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'task-status-'));
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'demo');
  writeJson(path.join(folder, 'workspace.json'), {
    stateGroups: { active: ['Active'], notStarted: ['New'] }, desktops: [{ number: 1, folder: 'C:/Demo/App' }], copyFolders: [root],
    repos: [{ name: 'Api', id: 'a', repository: 'api-repo' }]
  });
  writeJson(path.join(folder, 'priorities.json'), {
    tasks: { 9001: { title: 'The lamp stays on' }, 9002: { title: 'The door is slow' }, 9003: { title: 'First half' }, 9004: { title: 'Second half' }, 9005: { title: 'Fifth' } },
    doneTogether: [[9004, 9003]], togetherTitles: { '9004+9003': 'Both halves' }
  });
  if (taskSettings) writeJson(path.join(folder, 'tasks.json'), { tasks: taskSettings });
  return {
    root, folder,
    write: (name, content) => writeJson(path.join(folder, name), content),
    link: (sessionId, keys) => writeJson(path.join(folder, 'session-links.json'), { [sessionId]: keys }),
    links: () => (fs.existsSync(path.join(folder, 'session-links.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'session-links.json'), 'utf8')) : {}),
    exists: name => fs.existsSync(path.join(folder, name)),
    statusFile: key => path.join(folder, 'status', `${key}.jsonl`),
    statuses: key => fs.readFileSync(path.join(folder, 'status', `${key}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    hasErrors: () => fs.existsSync(path.join(root, 'hook-errors.log'))
  };
}

function environment(cockpit, extra = {}) {
  // The tests may run inside a Claude session, which has its own id
  const { CLAUDE_PROJECT_DIR, TASK_STATUS_OFF, CLAUDE_CODE_SESSION_ID, ...inherited } = process.env;
  return { ...inherited, TASK_STATUS_FOLDER: cockpit.root, ...extra };
}

function run(script, cockpit, { args = [], input = '', env = {} } = {}) {
  return spawnSync(process.execPath, [path.join(__dirname, script), ...args], { input, env: environment(cockpit, env), encoding: 'utf8' });
}

function runHook(cockpit, input, env) {
  const result = run('hook.js', cockpit, { input: typeof input === 'string' ? input : JSON.stringify({ session_id: SESSION, cwd: 'C:\\Demo\\App', ...input }), env });
  const context = result.stdout ? JSON.parse(result.stdout).hookSpecificOutput.additionalContext : null;
  return { ...result, context };
}

// A transcript with the given entries and the Stop hook after it. An entry can also be a damaged line.
function runStop(cockpit, entries, more = {}) {
  const transcript = path.join(cockpit.root, 'transcript.jsonl');
  fs.writeFileSync(transcript, entries.map(entry => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n') + '\n');
  return runHook(cockpit, { hook_event_name: 'Stop', transcript_path: transcript, stop_hook_active: false, background_tasks: [], ...more });
}

const report = (cockpit, args, input) => run('taskStatus.js', cockpit, { args: ['--session', SESSION, ...args], input });

function start(script, cockpit, args) {
  const child = spawn(process.execPath, [path.join(__dirname, script), ...args], { env: environment(cockpit), stdio: 'ignore' });
  return new Promise(resolve => child.on('exit', resolve));
}

module.exports = { SESSION, createCockpit, run, runHook, runStop, report, start };
