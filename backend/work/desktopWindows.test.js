// Run: node --test backend/work/desktopWindows.test.js
// Opens no window and switches no desktop. Of the AutoHotkey script only functions that calculate are called here,
// with invented monitors, keys and desktops, and never RunCommand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const createWorkRouter = require('./router');
const { createCockpit, config } = require('./testWorkspace');
const { createDesktopWindows, runScript, findProgram, AUTOHOTKEY_PATHS } = require('./desktopWindows');

const SCRIPT = path.join(__dirname, '..', '..', 'user_data', 'cockpit-windows.ahk');
const ANY_FILE = __filename;
const NUMBERS = config.desktops.map(desktop => desktop.number);

async function setUp(t, options) {
  const { cockpitDir } = createCockpit(t);
  const calls = [];
  const desktopWindows = createDesktopWindows({
    pageUrl: 'http://page', profileFolder: 'X:\\profile', chromePaths: [ANY_FILE], ...options,
    run: async args => { calls.push(args); return options.run(args); }
  });
  const server = express().use(createWorkRouter({ cockpitDir, desktopWindows })).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  t.mock.method(console, 'error', () => {});
  const post = async url => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST' });
    return [response.status, await response.json()];
  };
  return { post, calls };
}

const printed = (...lines) => async () => lines.map(line => `${line}\n`).join('');

test('the three addresses start the script with the desktops of the workspace', async t => {
  const { post, calls } = await setUp(t, { run: printed('opened\tDesktop 1', 'done\t') });
  for (const url of ['open-all', 'open/2', 'show/1']) {
    assert.deepEqual(await post(`/project/windows/${url}`), [200, { ok: true, message: 'Opened 1 window.' }]);
  }
  const rest = ['http://page/w/project', 'X:\\profile', ANY_FILE];
  assert.deepEqual(calls, [['open', NUMBERS.join(','), ...rest], ['open', '2', ...rest], ['show', '1', ...rest]]);

  assert.equal((await post('/project/windows/open/99'))[0], 404);
  assert.equal((await post('/unknown/windows/open-all'))[0], 404);
  assert.equal(calls.length, 3);
});

test('the answer says what worked and what did not', async () => {
  const answerTo = (...lines) => createDesktopWindows({ chromePaths: [ANY_FILE], run: printed(...lines) }).open('project', [1]);
  assert.deepEqual(await answerTo('unchanged\tDesktop 1', 'unchanged\tDesktop 2', 'done\t'), { ok: true, message: '2 windows already open.' });
  assert.deepEqual(await answerTo('moved\tDesktop 1', 'unchanged\tDesktop 2', 'done\t'), { ok: true, message: 'Put 1 window back in place.' });
  assert.deepEqual(await answerTo('shown\tDesktop 3 chat', 'shown\tDesktop 3 tasks', 'done\t'), { ok: true, message: 'Showed 2 windows.' });
  assert.deepEqual(await answerTo('opened\tDesktop 1', 'problem\tDesktop 3: the window did not open.', 'done\t'),
    { ok: false, message: 'Opened 1 window. Desktop 3: the window did not open.' });
  assert.deepEqual(await answerTo('opened\tDesktop 1'), { ok: false, message: 'Opened 1 window. The windows script did not finish.' });
});

test('only one request at a time, and after a failure the next one works again', async t => {
  let finish, reportStart;
  const started = new Promise(resolve => { reportStart = resolve; });
  const answers = [() => new Promise(resolve => { finish = resolve; reportStart(); }), () => { throw new Error('It broke'); }, printed('done\t')];
  const { post, calls } = await setUp(t, { run: () => answers.shift()() });
  const first = post('/project/windows/open-all');
  await Promise.race([started, first.then(answer => assert.fail(`The script was not started: ${answer}`))]);
  const [status, body] = await post('/project/windows/show/1');
  assert.deepEqual([status, body.error, calls.length], [409, 'The windows are just being opened. Try again in a moment.', 1]);
  finish('done\t\n');
  assert.equal((await first)[0], 200);
  assert.deepEqual(await post('/project/windows/open-all'), [500, { error: 'It broke' }]);
  assert.equal((await post('/project/windows/open-all'))[0], 200);
});

test('without Chrome the script is not started', async t => {
  const { post, calls } = await setUp(t, { chromePaths: ['X:\\no\\chrome.exe'], run: printed('done\t') });
  assert.deepEqual(await post('/project/windows/open-all'), [500, { error: 'Chrome was not found on this PC, so no window can be opened.' }]);
  assert.equal(calls.length, 0);
});

// ---------- the AutoHotkey script ----------

const hasAutoHotkey = () => { try { return Boolean(findProgram('AutoHotkey', AUTOHOTKEY_PATHS)); } catch { return false; } };
const withAutoHotkey = { skip: !hasAutoHotkey() && 'AutoHotkey v2 is not installed' };

// Runs `code` with the functions of the script and returns the printed lines.
async function runWithScript(t, code, timeLimitMs = 15000) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-windows-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const scriptPath = path.join(folder, 'test.ahk');
  fs.writeFileSync(scriptPath, `\ufeff#Requires AutoHotkey v2.0\n#Include "${SCRIPT}"\n${code}\nExitApp\n`);
  return (await runScript([], { scriptPath, timeLimitMs })).trim().split(/\r?\n/);
}

test('tasks go to the left monitor and the chat to the next one', withAutoHotkey, async t => {
  const lines = await runWithScript(t, `
monitor(left, top, right, bottom) => { left: left, top: top, right: right, bottom: bottom }
show(name, monitors) {
    for window in WindowsOfDesktop(3, SortFromLeft(monitors))
        Report(name, window.title "|" window.path "|" window.monitor.left "," window.monitor.top)
}
main := monitor(0, 0, 1920, 1032)
show("one", [main])
show("secondRight", [main, monitor(1920, 0, 4480, 1392)])
show("secondLeft", [main, monitor(-2560, 200, 0, 1592)])
show("secondBelow", [monitor(0, 1080, 1920, 2112), main])
show("three", [monitor(1920, 0, 3840, 1032), monitor(3840, 0, 5760, 1032), main])`);
  assert.deepEqual(lines, [
    'one\tDesktop 3|/desktop/3|0,0',
    'secondRight\tDesktop 3 tasks|/desktop/3/main|0,0', 'secondRight\tDesktop 3 chat|/desktop/3/side|1920,0',
    'secondLeft\tDesktop 3 tasks|/desktop/3/main|-2560,200', 'secondLeft\tDesktop 3 chat|/desktop/3/side|0,0',
    'secondBelow\tDesktop 3 tasks|/desktop/3/main|0,0', 'secondBelow\tDesktop 3 chat|/desktop/3/side|0,1080',
    'three\tDesktop 3 tasks|/desktop/3/main|0,0', 'three\tDesktop 3 chat|/desktop/3/side|1920,0'
  ]);
});

test('a held key and a missing desktop are named, and the script ends', withAutoHotkey, async t => {
  const lines = await runWithScript(t, `
answers := [true, true, false]
WaitForReleasedKeys(() => answers.RemoveAt(1), 1000)
Report("released", answers.Length)
Report("found", FindDesktop(2, ["first", "second"]))
FindDesktop(4, ["first", "second"])
OnError((error, *) => StopEarly(error.Message))
WaitForReleasedKeys(() => true, 1000)
Report("not reached")`);
  assert.deepEqual(lines, [
    'released\t0', 'found\tsecond', 'problem\tDesktop 4: Windows has only 2 desktops.',
    'problem\tStopped, because a key or a mouse button was held down for 1 seconds.', 'done'
  ]);
});

test('the script stops at its own time limit, and the backend stops one that hangs', withAutoHotkey, async t => {
  const startedAt = Date.now();
  const limited = await runWithScript(t, 'StopAfter(1000)\nSleep 60000');
  assert.deepEqual(limited, ['problem\tStopped, because it took longer than 1 seconds.', 'done']);

  assert.deepEqual(await runWithScript(t, 'Report("opened", "Desktop 1")\nSleep 60000', 1500), ['opened\tDesktop 1']);
  await assert.rejects(runWithScript(t, 'this is not ( valid'), /The windows script failed/);
  assert.ok(Date.now() - startedAt < 15000);
});
