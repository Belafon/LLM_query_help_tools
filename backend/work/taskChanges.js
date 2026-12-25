// The changes that the pages can make to one task. `context` is { workspace: { folder, config }, task }.
const fs = require('fs');
const path = require('path');
const { changeJson } = require('./jsonFiles');
const { idsOf, findSubtask } = require('./taskKeys');
const { setPriorityByHand } = require('./rankingModel');
const { WAITING, setState } = require('./devopsWriter');
const { listTargetStates } = require('./loadWorkOverview');
const {
  InputError, changeTaskSettings, changeDesktop, changeSplit, changeNotSplitReason, changeNote, changeLinkedSession, changeUnlinkedSession
} = require('./taskSettings');
const { toOneLine, toStatusTexts, findTextProblems, appendStatus, listReportedSubtasks } = require('../taskStatus/statusHistory');

const MAX_COMMENT_LENGTH = 300;

// ---------- own settings ----------

const SETTING_CHANGES = {
  desktop: ({ desktop }, { workspace }) => changeDesktop(desktop, workspace.config.desktops),
  split: ({ split, basedOn }, { workspace, task }) => changeSplit(split, listReportedSubtasks(workspace, task.key), basedOn),
  notSplitReason: ({ notSplitReason }) => changeNotSplitReason(notSplitReason),
  note: ({ note, noteColor }) => changeNote(note, noteColor),
  linkSession: ({ linkSession, subtask }) => changeLinkedSession(linkSession, subtask),
  unlinkSession: ({ unlinkSession }) => changeUnlinkedSession(unlinkSession)
};

function savePriority({ workspace, task }, { priority, taskId }) {
  if (!idsOf(task.key).includes(taskId)) throw new InputError('"taskId" must be one of the numbers of this task.');
  const isPriority = priority === null || (Number.isInteger(priority) && priority >= 1 && priority <= 10);
  if (!isPriority) throw new InputError('A priority is a whole number from 1 to 10.');
  changeJson(path.join(workspace.folder, 'priorities.json'), priorities => setPriorityByHand(priorities, taskId, priority));
}

function saveSetting(context, body) {
  const names = [...Object.keys(SETTING_CHANGES), 'priority'].filter(name => name in body);
  if (names.length !== 1) throw new InputError('Send exactly one change.');
  if (names[0] === 'priority') return savePriority(context, body);
  return changeTaskSettings(context.workspace, context.task.key, SETTING_CHANGES[names[0]](body, context));
}

// ---------- the user's own status ----------

function saveUserStatus({ workspace, task }, body) {
  const { step, ...texts } = toStatusTexts(body);
  const problems = findTextProblems({ ...texts, step: '' }, ['now']);
  if (problems.length) throw new InputError(problems.join(' '));
  const subtask = body.subtask ? String(body.subtask) : null;
  if (subtask && !findSubtask(task.settings, subtask)) throw new InputError('This subtask does not exist any more.');
  appendStatus(workspace, task.key, { at: new Date().toISOString(), sessionId: null, subtask, source: 'user', ...texts });
}

// ---------- the state in DevOps ----------

function readExpected({ task }, expected) {
  const ids = idsOf(task.key);
  const items = Array.isArray(expected) ? expected.filter(item => item && ids.includes(item.id) && Number.isInteger(item.rev)) : [];
  if (items.length !== ids.length || new Set(items.map(item => item.id)).size !== ids.length) {
    throw new InputError('"expected" must have the id and rev of every task. Reload the page and try again.');
  }
  return items.map(({ id, rev }) => ({ id, rev }));
}

function readComment(state, value) {
  const comment = toOneLine(value);
  if (state === WAITING && !comment) throw new InputError('Write in one line what the task waits for.');
  if (state !== WAITING && comment) throw new InputError('A comment can be saved only with the state Waiting.');
  if (comment.length > MAX_COMMENT_LENGTH) throw new InputError(`The comment has ${comment.length} characters, at most ${MAX_COMMENT_LENGTH} are allowed.`);
  return comment;
}

function logDevopsChange(workspace, change) {
  try {
    fs.appendFileSync(path.join(workspace.folder, 'devops-changes.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...change })}\n`);
  } catch (error) {
    // DevOps has the change already, so this must not look like a failed one
    console.error(`The change of #${change.id} could not be written to devops-changes.jsonl:`, error.message);
  }
}

async function changeState({ workspace, task }, body) {
  const { state, desktop = null } = body;
  if (!task.isOpen) throw new InputError('This task is not one of your open tasks any more. Reload the page.');
  if (!listTargetStates(workspace.config).includes(state)) throw new InputError('This state cannot be set from here.');
  const comment = readComment(state, body.comment);
  const items = readExpected({ task }, body.expected);
  if (desktop !== null) {
    // Everything that can go wrong with the desktop has to go wrong before DevOps is changed
    changeDesktop(desktop, workspace.config.desktops)({});
    changeJson(path.join(workspace.folder, 'tasks.json'), () => {});
  }

  await setState(workspace.config.devops, { items, state, comment, onChanged: change => logDevopsChange(workspace, change) });

  if (desktop === null) return;
  try {
    changeTaskSettings(workspace, task.key, changeDesktop(desktop, workspace.config.desktops));
  } catch (error) {
    throw new Error(`The state was changed in DevOps, but the desktop was not saved. ${error.message}`);
  }
}

module.exports = { saveSetting, saveUserStatus, changeState };
