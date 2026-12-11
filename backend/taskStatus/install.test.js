// Run with: node --test "backend/taskStatus/*.test.js"   Always with --file, never against the real settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { SESSION, createCockpit } = require('./testWorkspace');

function createSettings(t, content) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'task-status-install-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'settings.json');
  if (content !== undefined) fs.writeFileSync(file, content);
  const install = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'install.js'), ...args, '--file', file], { encoding: 'utf8' });
  return { folder, install, read: () => fs.readFileSync(file, 'utf8') };
}

const EXISTING = `${JSON.stringify({
  model: 'x', permissions: { allow: ['Bash(git *)'], deny: ['Read(.env)'] },
  hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other' }] }], PreToolUse: [] }
}, null, 4)}\n`.replace(/\n/g, '\r\n');

test('without --apply nothing is written', t => {
  const settings = createSettings(t, EXISTING);
  assert.match(settings.install().stdout, /Would be added[\s\S]*Nothing was changed/);
  assert.equal(settings.read(), EXISTING);
  assert.deepEqual(fs.readdirSync(settings.folder), ['settings.json']);
});

test('--apply keeps everything else and makes a backup, twice changes nothing, --remove restores the file exactly', t => {
  const settings = createSettings(t, EXISTING);
  assert.equal(settings.install('--apply').status, 0);
  const applied = settings.read();
  const { hooks, permissions, model } = JSON.parse(applied);
  assert.equal(model, 'x');
  assert.deepEqual(hooks.Stop.map(group => group.hooks[0].command), ['other', 'node']);
  assert.match(hooks.SessionStart[0].hooks[0].args[1], /^try \{ require\('[A-Z]:\/.*\/backend\/taskStatus\/hook\.js'\) \} catch \{\}$/);
  assert.deepEqual(permissions.allow.map(rule => rule.split('(')[0]), ['Bash', 'Bash', 'PowerShell']);
  assert.deepEqual(permissions.deny, ['Read(.env)']);

  const backups = () => fs.readdirSync(settings.folder).filter(name => name.includes('backup'));
  assert.equal(fs.readFileSync(path.join(settings.folder, backups()[0]), 'utf8'), EXISTING);
  assert.match(settings.install('--apply').stdout, /Nothing to change/);
  assert.equal(settings.read(), applied);
  assert.equal(backups().length, 1);

  assert.equal(settings.install('--remove').status, 0);
  assert.equal(settings.read(), EXISTING);
  assert.match(settings.install('--remove').stdout, /Nothing to change/);
});

test('the installed command answers like the hook, and is silent when the file is missing', t => {
  const settings = createSettings(t);
  settings.install('--apply');
  const [, code] = JSON.parse(settings.read()).hooks.Stop[0].hooks[0].args;
  const cockpit = createCockpit(t);
  cockpit.link(SESSION, ['9001']);
  const input = JSON.stringify({ hook_event_name: 'SessionStart', session_id: SESSION, cwd: 'C:/Demo/App' });
  const { TASK_STATUS_OFF, ...inherited } = process.env;
  const runCode = text => spawnSync(process.execPath, ['-e', text], { input, encoding: 'utf8', env: { ...inherited, TASK_STATUS_FOLDER: cockpit.root } });
  assert.match(runCode(code).stdout, /Task 9001/);
  const missing = runCode(code.replace('hook.js', 'other-branch.js'));
  assert.deepEqual([missing.status, missing.stdout, missing.stderr], [0, '', '']);
});

test('works without a settings file, and refuses a damaged one', t => {
  const missing = createSettings(t);
  assert.equal(missing.install('--apply').status, 0);
  assert.equal(missing.install('--remove').status, 0);
  assert.equal(missing.read(), '{}\n');

  const damaged = createSettings(t, '{"model": ');
  assert.equal(damaged.install('--apply').status, 1);
  assert.equal(damaged.read(), '{"model": ');
});
