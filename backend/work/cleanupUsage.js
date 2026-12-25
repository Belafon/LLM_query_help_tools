// Who uses a folder now: open Claude sessions and running programs.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { normalizePath, isInside } = require('./folderPaths');

const TIMEOUT_MS = 20 * 1000;
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const LIST_PROGRAMS = `[Console]::OutputEncoding = [Text.Encoding]::UTF8
ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine)`;

// Nothing may be deleted when the answer is missing, so every failure is an error here
function readOutputOf(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES }, (error, output) => {
      if (error) reject(error);
      else resolve(output);
    });
  });
}

async function readJsonFrom(command, args) {
  const answer = JSON.parse(await readOutputOf(command, args));
  if (!Array.isArray(answer)) throw new Error('Not a list');
  return answer;
}

// Old background sessions stay in the list without a process. Nobody has them open, but they could be continued.
async function listSessions() {
  const agents = await readJsonFrom('claude', ['agents', '--json']);
  return agents.filter(agent => typeof agent.cwd === 'string')
    .map(agent => ({ id: agent.sessionId, folder: agent.cwd, name: agent.name || '', isOpen: Boolean(agent.pid) }));
}

// This app runs git in the folders while it checks them
function isOwnGit(program, programById) {
  if (!/^git(\.exe)?$/i.test(program.name)) return false;
  const seen = new Set();
  for (let current = program; current && !seen.has(current.id); current = programById.get(current.parentId)) {
    if (current.id === process.pid) return true;
    seen.add(current.id);
  }
  return false;
}

async function listWindowsPrograms() {
  const encodedCommand = Buffer.from(LIST_PROGRAMS, 'utf16le').toString('base64');
  const answer = await readJsonFrom('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand]);
  return answer.map(({ ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine }) => ({
    id: ProcessId, parentId: ParentProcessId, name: Name || '', text: `${ExecutablePath || ''} ${CommandLine || ''}`
  }));
}

// The lines of "ps -A -o pid= -o ppid= -o args=": two numbers, then the whole command line. Its first word names the program.
function readPsLines(output) {
  return output.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/)).filter(Boolean)
    .map(([, id, parentId, commandLine]) => ({
      id: Number(id), parentId: Number(parentId), name: path.posix.basename(commandLine.split(/\s/)[0]), text: commandLine
    }));
}

// The folder that a program works in. Only Linux shows it in /proc, and only for the programs of the same user.
function readWorkFolder(id) {
  try {
    return fs.readlinkSync(`/proc/${id}/cwd`);
  } catch {
    return '';
  }
}

// Linux and macOS. A program that only works in the folder, such as a shell, does not name it in its command line.
async function listOtherPrograms() {
  const programs = readPsLines(await readOutputOf('ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'args=']));
  return programs.map(program => ({ ...program, text: `${program.text} ${readWorkFolder(program.id)}` }));
}

async function listPrograms() {
  const programs = process.platform === 'win32' ? await listWindowsPrograms() : await listOtherPrograms();
  // A system always has some, so an empty list means that it could not be read
  if (!programs.length) throw new Error('No programs found');
  const programById = new Map(programs.map(program => [program.id, program]));
  return programs.filter(program => program.id !== process.pid && !isOwnGit(program, programById));
}

const escapeForSearch = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// H:/wt/4363-api is not in H:/wt/4363-api-run. Git Bash writes /h/wt, and some programs double the backslashes.
function mentionsFolder(text, folder) {
  const normalized = normalizePath(folder);
  const bashForm = normalized.replace(/^([a-z]):/, '/$1');
  const searched = text.replace(/[\\/]+/g, '/').toLowerCase();
  return new RegExp(`(^|[^a-z0-9])(${escapeForSearch(normalized)}|${escapeForSearch(bashForm)})($|[/"'\\s;,|&)=])`).test(searched);
}

// `sessions` are from the list above, `openSessions` from the overview, which knows where they worked
function describeUsage(folder, { sessions, programs, openSessions }) {
  const here = sessions.filter(session => isInside(session.folder, folder));
  const workedHere = openSessions.filter(session =>
    !here.some(({ id }) => id === session.id) && session.workFolders.some(workFolder => isInside(workFolder, folder)));
  const runningHere = programs.filter(program => mentionsFolder(program.text, folder));
  return {
    blockers: [
      ...here.filter(session => session.isOpen).map(session => `An open Claude session has its folder here${session.name ? `: ${session.name}` : ''}`),
      ...[...new Set(runningHere.map(program => program.name))].map(name => `A running program uses it: ${name}`)
    ],
    findings: [
      ...here.filter(session => !session.isOpen).map(session => `A stopped background session of Claude has its folder here${session.name ? `: ${session.name}` : ''}`),
      ...workedHere.map(session => `An open Claude session worked here${session.title ? `: ${session.title}` : ''}`)
    ]
  };
}

module.exports = { listSessions, listPrograms, readPsLines, describeUsage, mentionsFolder };
