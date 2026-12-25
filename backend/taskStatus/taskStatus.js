// The command task-status: Claude reports what it does. See messages.js for how Claude is told to call it.
//   --now .. --next .. [--last ..] [--needs-you ..] [--step ..] [--subtask <id>] [--asked-in <session id>] [--replace]
//                                  report a status. --asked-in names the session that waits for the user's answer, when
//                                  it is not this one. --stdin takes the same fields as JSON, or a list of statuses, each
//                                  with its "task", which are saved together or not at all.
//   --split                        save the subtasks: {"reason":"","subtasks":[{"title":"","brief":"","branches":[]}]} on stdin
//   --not-split-reason ".."        say why the task has no subtasks
//   --unlink <task>                this session does not work on the task
// With --session <id>, which a command of a Claude session may leave out, and with --task <number> when the session is not
// linked to exactly one task.
const fs = require('fs');
const { parseArgs } = require('util');
const { listWorkspaces, containsAnyFolder, readTasks, findTask } = require('./workspaces');
const { linkSession, unlinkSession, findLinkedTasks, isLinkedByHand, isCheckSession } = require('./sessionLinks');
const { TEXT_FIELDS, toStatusTexts, findTextProblems, appendStatus, readHistory, listReportedSubtasks } = require('./statusHistory');
const { savedStatus, savedSplit } = require('./messages');
const { subtasksOf, subtaskId, findSubtask } = require('../work/taskKeys');
const { InputError, changeTaskSettings, changeSplit, changeNotSplitReason } = require('../work/taskSettings');

const CAN_REPLACE_FOR_MS = 2 * 60 * 1000;
const FIELDS = ['session', 'task', 'subtask', ...TEXT_FIELDS, 'askedIn', 'replace'];
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------- input ----------

function readArguments() {
  const text = { type: 'string' };
  const flag = { type: 'boolean' };
  try {
    const { values } = parseArgs({ options: {
      session: text, task: text, subtask: text, now: text, last: text, next: text, 'needs-you': text, step: text, 'asked-in': text,
      replace: flag, stdin: flag, split: flag, 'not-split-reason': text, unlink: text
    } });
    const { 'needs-you': needsYou, 'asked-in': askedIn, ...others } = values;
    return { ...others, ...(needsYou !== undefined && { needsYou }), ...(askedIn !== undefined && { askedIn }) };
  } catch (error) {
    throw new InputError(`${error.message}\nIf a text contains quotes, the shell may have split it. Pipe the fields as JSON to --stdin instead.`);
  }
}

function readStandardInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8').replace(/^﻿/, '')) || {};
  } catch (error) {
    throw new InputError(`The text on stdin is not valid JSON: ${error.message}`);
  }
}

function checkKnownFields(fields, where = '') {
  const unknown = Object.keys(fields).filter(name => !FIELDS.includes(name));
  if (unknown.length) throw new InputError(`Unknown fields on stdin${where}: ${unknown.join(', ')}. Known: ${FIELDS.join(', ')}.`);
}

// One status, or a list of them
function readStatusFields() {
  const input = readStandardInput();
  if (!Array.isArray(input)) {
    checkKnownFields(input);
    return input;
  }
  if (!input.length) throw new InputError('The list on stdin is empty. Nothing was saved.');
  input.forEach((fields, index) => {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new InputError(`Status ${index + 1} on stdin is not an object. Nothing was saved.`);
    checkKnownFields(fields, ` in status ${index + 1}`);
  });
  return input;
}

// ---------- which task ----------

const describeTasks = tasks => tasks.map(task => `  ${task.key}  ${task.title}`).join('\n');

// Task numbers are only unique inside a workspace, so the session's own workspace goes first
function findNamedTask(places, taskName) {
  const isOwnPlace = ({ workspace, linkedTasks }) => linkedTasks.length > 0 || containsAnyFolder(workspace, [process.cwd()]);
  const ordered = [...places.filter(isOwnPlace), ...places.filter(place => !isOwnPlace(place))];
  const found = ordered.map(({ workspace, tasks }) => ({ workspace, task: findTask(tasks, taskName) })).find(({ task }) => task);
  if (!found) throw new InputError(`Unknown task ${taskName}. Nothing was saved.`);
  return found;
}

function findLinkedTask(places) {
  const linked = places.flatMap(({ workspace, linkedTasks }) => linkedTasks.map(task => ({ workspace, task })));
  if (linked.length === 1) return linked[0];
  if (!linked.length) throw new InputError('This session is not linked to a task. Add --task <number>. Nothing was saved.');
  throw new InputError(`This session works on several tasks. Add --task with one of them. Nothing was saved.\n${describeTasks(linked.map(({ task }) => task))}`);
}

function checkSubtask(task, subtask) {
  if (!subtask || findSubtask(task.settings, subtask)) return;
  const known = subtasksOf(task.settings);
  throw new InputError(known.length
    ? `Task ${task.key} has no subtask ${subtask}. Nothing was saved. Known:\n${known.map((other, index) => `  ${subtaskId(other, index)}  ${other.title}`).join('\n')}`
    : `Task ${task.key} has no subtasks. Leave out --subtask. Nothing was saved.`);
}

// ---------- what can be done ----------

function findReplaceable(workspace, task, sessionId, subtask) {
  const own = readHistory(workspace, task.key).filter(status => status.sessionId === sessionId && status.subtask === subtask).pop();
  return own && Date.now() - Date.parse(own.at) <= CAN_REPLACE_FOR_MS ? own : null;
}

function reportStatus(fields, { workspace, task }) {
  const texts = toStatusTexts(fields);
  const subtask = fields.subtask ? String(fields.subtask) : null;
  checkSubtask(task, subtask);

  const replaced = fields.replace ? findReplaceable(workspace, task, fields.session, subtask) : null;
  const isCheck = isCheckSession(workspace, fields.session);
  // What a working session needs from the user, the user answers in that session. A check only reports what others need.
  const askedIn = fields.askedIn || (texts.needsYou && !isCheck ? fields.session : null);
  const entry = {
    at: new Date().toISOString(), sessionId: fields.session, subtask, source: 'claude',
    ...texts, ...(askedIn ? { askedIn } : {}), ...(replaced ? { replaces: replaced.at } : {})
  };
  if (fields.task && !isCheck) linkSession(workspace, fields.session, task.key);
  appendStatus(workspace, task.key, entry);
  return `${fields.replace && !replaced ? 'There was no status of this session from the last 2 minutes, so this is a new one.\n' : ''}${savedStatus(task, entry)}`;
}

function saveSplit(split, { workspace, task }) {
  if (!split.reason) throw new InputError('"reason" is missing. Say why the task is split. Nothing was saved.');
  changeTaskSettings(workspace, task.key, changeSplit(split, listReportedSubtasks(workspace, task.key)));
  return savedSplit(findTask(readTasks(workspace), task.key));
}

function saveNotSplitReason(reason, { workspace, task }) {
  changeTaskSettings(workspace, task.key, changeNotSplitReason(reason));
  return `Saved for task ${task.key}: not split, because: ${reason}`;
}

function unlink(sessionId, { workspace, task }) {
  if (isLinkedByHand(task, sessionId)) throw new InputError(`The user linked this session to task ${task.key} by hand, so only the user can remove it.`);
  unlinkSession(workspace, sessionId, task.key);
  return `This session is not linked to task ${task.key} any more.`;
}

// ---------- the command ----------

function findFieldProblems(fields, isStatus) {
  const problems = isStatus ? findTextProblems(toStatusTexts(fields), ['now', 'next']) : [];
  if (isStatus && fields.askedIn && !SESSION_ID.test(String(fields.askedIn))) {
    problems.push(`"askedIn" must be the id of a Claude session, the name of its transcript without .jsonl. "${fields.askedIn}" is not one.`);
  }
  return problems;
}

function checkFields(fields, isStatus) {
  const problems = findFieldProblems(fields, isStatus);
  if (!fields.session) problems.unshift('"session" is missing. It is the id of this Claude session.');
  if (problems.length) throw new InputError(problems.join('\n'));
}

function listPlaces(sessionId) {
  return listWorkspaces().map(workspace => {
    const tasks = readTasks(workspace);
    return { workspace, tasks, linkedTasks: findLinkedTasks(workspace, tasks, sessionId) };
  });
}

// A list on stdin, for example of a session that checks all tasks. Every status is checked before the first one is saved.
function reportStatuses(list, session) {
  if (!session) throw new InputError('"session" is missing. It is the id of this Claude session.');
  const places = listPlaces(session);
  const problems = [];
  const found = list.map((fields, index) => {
    const name = `Status ${index + 1}${fields.task ? ` (task ${fields.task})` : ''}`;
    const own = findFieldProblems(fields, true);
    if (!fields.task) own.unshift('"task" is missing. Each status of a list names its task.');
    try {
      const place = fields.task ? findNamedTask(places, String(fields.task)) : null;
      if (place) checkSubtask(place.task, fields.subtask ? String(fields.subtask) : null);
      if (!own.length) return place;
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      own.push(error.message.replace(/ Nothing was saved\./, ''));
    }
    problems.push(`${name}: ${own.join(' ')}`);
    return null;
  });
  if (problems.length) throw new InputError(`Nothing was saved.\n${problems.join('\n')}`);
  const saved = list.map((fields, index) => {
    reportStatus({ ...fields, task: String(fields.task), session }, found[index]);
    return `${found[index].task.key}${fields.subtask ? `, subtask ${fields.subtask}` : ''}`;
  });
  return `Saved ${saved.length} status${saved.length === 1 ? '' : 'es'}: ${saved.join('; ')}.`;
}

function main() {
  const options = readArguments();
  const notSplitReason = options['not-split-reason'];
  const isStatus = !options.split && !options.unlink && notSplitReason === undefined;
  const input = options.stdin && isStatus ? readStatusFields() : {};
  // Claude Code gives every command of a session the id of that session
  if (Array.isArray(input)) return reportStatuses(input, options.session || process.env.CLAUDE_CODE_SESSION_ID);
  const fields = { ...input, ...options };
  fields.session = fields.session || process.env.CLAUDE_CODE_SESSION_ID;
  checkFields(fields, isStatus);

  const places = listPlaces(fields.session);
  const taskName = fields.unlink || fields.task;
  const place = taskName ? findNamedTask(places, taskName) : findLinkedTask(places);

  if (fields.unlink) return unlink(fields.session, place);
  if (fields.split) return saveSplit(readStandardInput(), place);
  if (notSplitReason !== undefined) return saveNotSplitReason(notSplitReason, place);
  return reportStatus(fields, place);
}

try {
  console.log(main());
} catch (error) {
  console.error(error instanceof InputError ? error.message : `Nothing was saved: ${error.message}`);
  process.exitCode = 1;
}
