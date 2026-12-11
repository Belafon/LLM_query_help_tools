// Opens and shows the browser windows of the desktops with user_data/cockpit-windows.ahk.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'user_data', 'cockpit-windows.ahk');
const PAGE_URL = `http://localhost:${process.env.FRONTEND_PORT || 3000}`;
// The script stops itself after 90 s. This is only for a script that hangs.
const TIME_LIMIT_MS = 105000;

class WindowsBusyError extends Error {}

const { LOCALAPPDATA = '', ProgramFiles = '', 'ProgramFiles(x86)': ProgramFilesX86 = '' } = process.env;
const AUTOHOTKEY_PATHS = [
  path.join(LOCALAPPDATA, 'Programs', 'AutoHotkey', 'v2', 'AutoHotkey64.exe'),
  path.join(ProgramFiles, 'AutoHotkey', 'v2', 'AutoHotkey64.exe')
];
const CHROME_PATHS = [ProgramFiles, ProgramFilesX86, LOCALAPPDATA]
  .map(folder => path.join(folder, 'Google', 'Chrome', 'Application', 'chrome.exe'));

function findProgram(name, paths) {
  const found = paths.find(file => fs.existsSync(file));
  if (!found) throw new Error(`${name} was not found on this PC, so no window can be opened.`);
  return found;
}

// Its own profile keeps these windows apart from the user's normal Chrome.
function chooseProfileFolder() {
  return fs.existsSync('H:/') ? path.join('H:/', 'wt', 'cockpit-chrome') : path.join(LOCALAPPDATA, 'cockpit-chrome');
}

// Resolves to what the script printed, also when it was stopped halfway.
function runScript(args, { scriptPath = SCRIPT, timeLimitMs = TIME_LIMIT_MS } = {}) {
  const autoHotkey = findProgram('AutoHotkey v2', AUTOHOTKEY_PATHS);
  return new Promise((resolve, reject) => {
    // Without /ErrorStdOut a mistake in the script opens a dialog and waits for a click.
    execFile(autoHotkey, ['/ErrorStdOut=UTF-8', scriptPath, ...args], { timeout: timeLimitMs, windowsHide: true }, (error, stdout, stderr) => {
      if (error && !error.killed && !stdout) reject(new Error(`The windows script failed: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}

const countWindows = count => `${count} ${count === 1 ? 'window' : 'windows'}`;

function describeResult(output) {
  const lines = output.split(/\r?\n/).map(line => line.split('\t'));
  const textsOf = wanted => lines.filter(([kind]) => kind === wanted).map(([, text]) => text);
  const [opened, moved, shown, unchanged] = ['opened', 'moved', 'shown', 'unchanged'].map(kind => textsOf(kind).length);
  const problems = textsOf('problem');
  if (!textsOf('done').length) problems.push('The windows script did not finish.');

  const sentences = [];
  if (opened) sentences.push(`Opened ${countWindows(opened)}.`);
  if (moved) sentences.push(`Put ${countWindows(moved)} back in place.`);
  if (shown && !opened) sentences.push(`Showed ${countWindows(shown)}.`);
  if (unchanged && !opened && !moved) sentences.push(`${countWindows(unchanged)} already open.`);
  return { ok: problems.length === 0, message: [...sentences, ...problems].join(' ') };
}

// Tests replace `run` and the paths.
function createDesktopWindows({ pageUrl = PAGE_URL, profileFolder = chooseProfileFolder(), chromePaths = CHROME_PATHS, run = runScript } = {}) {
  let isRunning = false;

  async function runCommand(command, workspaceId, desktopNumbers) {
    if (isRunning) throw new WindowsBusyError('The windows are just being opened. Try again in a moment.');
    isRunning = true;
    try {
      const address = `${pageUrl}/w/${encodeURIComponent(workspaceId)}`;
      return describeResult(await run([command, desktopNumbers.join(','), address, profileFolder, findProgram('Chrome', chromePaths)]));
    } finally {
      isRunning = false;
    }
  }

  return {
    open: (workspaceId, desktopNumbers) => runCommand('open', workspaceId, desktopNumbers),
    show: (workspaceId, desktopNumber) => runCommand('show', workspaceId, [desktopNumber])
  };
}

module.exports = { createDesktopWindows, runScript, findProgram, AUTOHOTKEY_PATHS, WindowsBusyError };
