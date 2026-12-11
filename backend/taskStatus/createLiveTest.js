// Creates a folder for a test with a real Claude session: an invented workspace and task, and project settings with the hooks.
// node createLiveTest.js <folder>   Nothing in ~/.claude or in the real cockpit is changed.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

if (!process.argv[2]) {
  console.error('Usage: node createLiveTest.js <folder>, for example H:/wt/task-status-test');
  process.exit(1);
}
const testFolder = path.resolve(process.argv[2]);
const projectFolder = path.join(testFolder, 'project');
const cockpitFolder = path.join(testFolder, 'cockpit');
const settingsFile = path.join(projectFolder, '.claude', 'settings.json');

function writeJson(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(content, null, 2)}\n`);
}

writeJson(path.join(cockpitFolder, 'test', 'workspace.json'), { name: 'Test', desktops: [{ number: 1, folder: projectFolder }] });
writeJson(path.join(cockpitFolder, 'test', 'priorities.json'), { tasks: { 9001: { title: 'The greeting in hello.txt is wrong' } } });
fs.mkdirSync(projectFolder, { recursive: true });
fs.writeFileSync(path.join(projectFolder, 'hello.txt'), 'Helo world\n');
writeJson(settingsFile, { env: { TASK_STATUS_FOLDER: cockpitFolder } });
execFileSync(process.execPath, [path.join(__dirname, 'install.js'), '--apply', '--file', settingsFile], { stdio: 'inherit' });

console.log(`
1. Start "claude" in ${projectFolder}
2. Type: Fix the spelling in hello.txt for #9001
3. Claude must report a status with --task 9001, by itself or after "Stop hook says". Look at:
   ${path.join(cockpitFolder, 'test', 'status', '9001.jsonl')}
   ${path.join(cockpitFolder, 'test', 'session-links.json')} (the first report links the session)
   ${path.join(cockpitFolder, 'hook-errors.log')} (must not exist)
4. Type /exit, then "claude --continue", and ask: Which task is this and what is its status?
5. A prompt without work, for example "Thanks", must end without a reminder.
6. In a new session: Add a line to hello.txt. This has nothing to do with #9001.
   Claude may be asked about the task once. It must not be linked, so session-links.json must not have the new session.`);
