// Finds out from Claude's transcript whether work was done since the last prompt. The format is internal to Claude Code.
const fs = require('fs');

const FIRST_PIECE_BYTES = 256 * 1024;
const MAX_PIECE_BYTES = 4 * 1024 * 1024;
const MAX_BYTES_READ = 16 * 1024 * 1024;

// Yields the lines as buffers, the last one first, and reads only as much of the file as the caller asks for
function* readLinesFromEnd(filePath) {
  const file = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(file).size;
    let start = size;
    let pieceBytes = FIRST_PIECE_BYTES;
    let unfinished = Buffer.alloc(0);
    while (start > 0 && size - start < MAX_BYTES_READ) {
      const length = Math.min(pieceBytes, start);
      start -= length;
      const piece = Buffer.alloc(length);
      fs.readSync(file, piece, 0, length, start);
      const content = Buffer.concat([piece, unfinished]);

      let lineEnd = content.length;
      for (let newline = content.lastIndexOf(10); newline !== -1; newline = newline > 0 ? content.lastIndexOf(10, newline - 1) : -1) {
        if (newline + 1 < lineEnd) yield content.subarray(newline + 1, lineEnd);
        lineEnd = newline;
      }
      unfinished = content.subarray(0, lineEnd);
      pieceBytes = Math.min(pieceBytes * 2, MAX_PIECE_BYTES);
    }
    if (start === 0 && unfinished.length) yield unfinished;
  } finally {
    fs.closeSync(file);
  }
}

// Most lines are records of requests and attachments. Their first characters are enough to skip them.
function parseMessage(line) {
  const head = line.toString('latin1', 0, 160);
  if (/^\{"type":"(?!user"|assistant")/.test(head) || head.includes('"attachment":')) return null;
  try {
    const entry = JSON.parse(line.toString('utf8'));
    return entry && entry.message && !entry.isSidechain ? entry : null;
  } catch {
    return null;
  }
}

const blocksOf = entry => (Array.isArray(entry.message.content) ? entry.message.content : []);

function textOf(entry) {
  return typeof entry.message.content === 'string' ? entry.message.content : blocksOf(entry).map(block => block.text || '').join('\n');
}

const WRITTEN_BY_CLAUDE_CODE = /^\s*(<(task-notification|system-reminder|local-command-|command-name|bash-)|\[Request interrupted)/;

// Tool results, reminders and messages from other agents have the type "user" too
function isRealPrompt(entry) {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false;
  if (blocksOf(entry).some(block => block.type === 'tool_result')) return false;
  if (entry.origin && entry.origin.kind) return entry.origin.kind === 'human';
  return !WRITTEN_BY_CLAUDE_CODE.test(textOf(entry));
}

const CHANGES_FILES_OR_DELEGATES = new Set(['Edit', 'Write', 'NotebookEdit', 'Agent', 'Task']);
const RUNS_COMMANDS = new Set(['Bash', 'PowerShell']);

function isWork({ type, name, input }) {
  if (type !== 'tool_use') return false;
  if (CHANGES_FILES_OR_DELEGATES.has(name)) return true;
  return RUNS_COMMANDS.has(name) && !String(input && input.command).includes('taskStatus.js');
}

// lastReportAt is the time of the session's last status, or null
function hasUnreportedWork(transcriptPath, lastReportAt) {
  let workWasDone = false;
  for (const line of readLinesFromEnd(transcriptPath)) {
    const entry = parseMessage(line);
    if (!entry) continue;
    // Everything from here on is older than the report, so the report came after the last prompt
    if (lastReportAt && entry.timestamp <= lastReportAt) return false;
    if (isRealPrompt(entry)) return workWasDone;
    workWasDone = workWasDone || (entry.type === 'assistant' && blocksOf(entry).some(isWork));
    if (workWasDone && !lastReportAt) return true;
  }
  return workWasDone;
}

module.exports = { hasUnreportedWork, isWork };
