// The status history of a task: one JSON line per status, only appended.
const fs = require('fs');
const path = require('path');
const { isTaskKey, sharesNumber } = require('../work/taskKeys');

const MAX_TEXT_LENGTH = 300;
const TEXT_FIELDS = ['now', 'last', 'next', 'needsYou', 'step'];

const statusFolder = workspace => path.join(workspace.folder, 'status');

// ---------- writing ----------

const toOneLine = text => String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();

function shorten(text, maxLength) {
  const line = toOneLine(text);
  return line.length > maxLength ? `${line.slice(0, maxLength - 1).trimEnd()}…` : line;
}

const toStatusTexts = fields => Object.fromEntries(TEXT_FIELDS.map(name => [name, toOneLine(fields[name])]));

function findTextProblems(texts, requiredFields) {
  return [
    ...requiredFields.filter(name => !texts[name]).map(name => `"${name}" is missing.`),
    ...TEXT_FIELDS.filter(name => texts[name].length > MAX_TEXT_LENGTH)
      .map(name => `"${name}" has ${texts[name].length} characters, at most ${MAX_TEXT_LENGTH} are allowed.`)
  ];
}

// A full disk can leave half a line at the end. The next status must not become part of it.
function endsInsideLine(filePath) {
  const content = fs.existsSync(filePath) ? fs.readFileSync(filePath) : Buffer.alloc(0);
  return content.length > 0 && content[content.length - 1] !== 10;
}

// One write call, so lines of several processes do not mix
function appendStatus(workspace, taskKey, entry) {
  const filePath = path.join(statusFolder(workspace), `${taskKey}.jsonl`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${endsInsideLine(filePath) ? '\n' : ''}${JSON.stringify(entry)}\n`);
}

// ---------- reading ----------

function parseLine(line) {
  try {
    const entry = JSON.parse(line);
    return entry && typeof entry.at === 'string' ? entry : null;
  } catch {
    return null;
  }
}

// A file keeps the key that the task had at that time
function listHistoryFiles(workspace) {
  if (!fs.existsSync(statusFolder(workspace))) return [];
  return fs.readdirSync(statusFolder(workspace))
    .filter(name => name.endsWith('.jsonl'))
    .map(name => ({ key: path.basename(name, '.jsonl'), filePath: path.join(statusFolder(workspace), name) }))
    .filter(({ key }) => isTaskKey(key));
}

const readEntries = ({ filePath }) => fs.readFileSync(filePath, 'utf8').split('\n').map(parseLine).filter(Boolean);

// Oldest first, without damaged lines and without statuses that a better version replaced
function readHistory(workspace, taskKey) {
  const entries = listHistoryFiles(workspace)
    .filter(({ key }) => sharesNumber(key, taskKey))
    .flatMap(readEntries)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const identify = (at, entry) => `${at} ${entry.sessionId}`;
  const replaced = new Set(entries.filter(entry => entry.replaces).map(entry => identify(entry.replaces, entry)));
  return entries.filter(entry => !replaced.has(identify(entry.at, entry)));
}

// The ids of all subtasks that ever had a status. They must not be used for new subtasks.
const listReportedSubtasks = (workspace, taskKey) => readHistory(workspace, taskKey).map(status => status.subtask).filter(Boolean);

// When each session reported the last time, for any task
function readLastReports(workspace) {
  const lastReports = new Map();
  for (const { sessionId, at } of listHistoryFiles(workspace).flatMap(readEntries)) {
    if (sessionId && !(lastReports.get(sessionId) > at)) lastReports.set(sessionId, at);
  }
  return lastReports;
}

module.exports = { TEXT_FIELDS, toOneLine, shorten, toStatusTexts, findTextProblems, appendStatus, readHistory, listReportedSubtasks, readLastReports };
