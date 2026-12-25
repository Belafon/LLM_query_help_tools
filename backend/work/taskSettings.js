// What the user or Claude decides about a task: its desktop, subtasks and sessions, and the user's own label. Saved in tasks.json.
const { createHash } = require('crypto');
const path = require('path');
const { changeJson } = require('./jsonFiles');
const { NOTE_COLORS, settingsOf, subtasksOf, subtaskId, findSubtask } = require('./taskKeys');

const MAX_LENGTH = 1000;
const MAX_NOTE_LENGTH = 300;
const SESSION_ID = /^[\w-]{1,100}$/;
const SUBTASK_ID = /^[\w-]{1,40}$/;

// Somebody sent something that cannot be saved. The message is for them.
class InputError extends Error {}

// The change was made for an older version of what is saved now
class ConflictError extends InputError {}

const list = value => (Array.isArray(value) ? value : []);
const unique = values => [...new Set(values)];

function readText(value, name, { isRequired = false, maxLength = MAX_LENGTH } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (value !== undefined && value !== null && typeof value !== 'string') throw new InputError(`"${name}" must be a text.`);
  if (isRequired && !text) throw new InputError(`"${name}" is missing.`);
  if (text.length > maxLength) throw new InputError(`"${name}" has ${text.length} characters, at most ${maxLength} are allowed.`);
  return text;
}

function readTexts(value, name) {
  if (value !== undefined && (!Array.isArray(value) || value.some(text => typeof text !== 'string'))) throw new InputError(`"${name}" must be a list of texts.`);
  return unique(list(value).map(text => text.trim()).filter(Boolean));
}

function readSessionId(value) {
  if (typeof value !== 'string' || !SESSION_ID.test(value)) throw new InputError('This is not the id of a Claude session.');
  return value;
}

function readSubtaskId(value) {
  const id = value === undefined || value === null ? '' : String(value);
  if (id && !SUBTASK_ID.test(id)) throw new InputError('The id of a subtask may contain only letters, digits, "-" and "_".');
  return id;
}

// ---------- the single changes ----------

const without = (values, value) => list(values).filter(other => other !== value);

const changeDesktop = (number, desktops) => settings => {
  if (number === null) {
    delete settings.desktop;
    return;
  }
  if (!list(desktops).some(desktop => desktop.number === number)) throw new InputError(`There is no desktop ${number}.`);
  settings.desktop = number;
};

// The status history refers to the ids. So a known subtask keeps its id, and a new one never gets an id that was used before.
function giveIds(subtasks, oldSubtasks, usedIds) {
  const sentIds = subtasks.map(({ id }) => id).filter(Boolean);
  if (unique(sentIds).length < sentIds.length) throw new InputError('Two subtasks have the same id.');
  const free = oldSubtasks.filter(({ id }) => !sentIds.includes(id));
  const takeIdOfTitle = title => {
    const index = free.findIndex(subtask => subtask.title === title);
    return index < 0 ? null : free.splice(index, 1)[0].id;
  };
  let highest = Math.max(0, ...[...sentIds, ...oldSubtasks.map(({ id }) => id), ...usedIds].map(Number).filter(Number.isInteger));
  return subtasks.map(subtask => ({ ...subtask, id: subtask.id || takeIdOfTitle(subtask.title) || String(highest += 1) }));
}

// What was not sent stays as it was. An empty list was sent on purpose.
function keepWhatIsMissing(subtask, oldSubtasks) {
  const old = oldSubtasks.find(({ id }) => id === subtask.id) || {};
  return { ...subtask, branches: subtask.branches || list(old.branches), sessions: subtask.sessions || list(old.sessions) };
}

// Changes with everything that is saved about the subtasks. Null without subtasks.
function splitVersionOf(settings) {
  return subtasksOf(settings).length ? createHash('sha256').update(JSON.stringify(settings.split)).digest('hex').slice(0, 16) : null;
}

// `usedIds` are the subtask ids in the status history. `basedOn` is the version that the sender saw, undefined = do not check.
const changeSplit = (split, usedIds = [], basedOn) => settings => {
  if (basedOn !== undefined && basedOn !== splitVersionOf(settings)) {
    throw new ConflictError('The subtasks were changed in the meantime. Nothing was saved. To see the new subtasks, close this window and open it again. Copy any text that you typed before that.');
  }
  const oldSubtasks = subtasksOf(settings).map((subtask, index) => ({ ...subtask, id: subtaskId(subtask, index) }));
  if (split === null) {
    delete settings.split;
  } else {
    if (typeof split !== 'object' || !list(split.subtasks).length) throw new InputError('A split needs at least one subtask.');
    const subtasks = split.subtasks.map(subtask => ({
      id: readSubtaskId(subtask && subtask.id),
      title: readText(subtask && subtask.title, 'title of a subtask', { isRequired: true }),
      brief: readText(subtask.brief, 'brief'),
      branches: subtask.branches && readTexts(subtask.branches, 'branches'),
      sessions: subtask.sessions && readTexts(subtask.sessions, 'sessions').map(readSessionId)
    }));
    settings.split = {
      reason: readText(split.reason, 'reason'),
      subtasks: giveIds(subtasks, oldSubtasks, usedIds).map(subtask => keepWhatIsMissing(subtask, oldSubtasks))
    };
    delete settings.notSplitReason;
  }
  // A session that was linked to a subtask still belongs to the task
  const stillLinked = subtasksOf(settings).flatMap(subtask => subtask.sessions);
  const left = oldSubtasks.flatMap(subtask => list(subtask.sessions)).filter(id => !stillLinked.includes(id));
  if (left.length) settings.sessions = unique([...list(settings.sessions), ...left]);
};

const changeNotSplitReason = reason => settings => {
  if (subtasksOf(settings).length) throw new InputError('This task has subtasks. Remove the split first.');
  settings.notSplitReason = readText(reason, 'notSplitReason');
};

// The user's own label. An empty one removes it, and without a colour it keeps the one it has.
const changeNote = (note, color) => settings => {
  const text = readText(note, 'note', { maxLength: MAX_NOTE_LENGTH });
  if (color !== undefined && !NOTE_COLORS.includes(color)) throw new InputError(`The colour of a label can be ${NOTE_COLORS.join(', ')}.`);
  if (text) {
    settings.note = text;
    if (color) settings.noteColor = color;
  } else {
    delete settings.note;
    delete settings.noteColor;
  }
};

function removeSession(settings, sessionId) {
  for (const place of [settings, ...subtasksOf(settings)]) if (place.sessions) place.sessions = without(place.sessions, sessionId);
}

const changeLinkedSession = (sessionId, idOfSubtask = null) => settings => {
  readSessionId(sessionId);
  const subtask = findSubtask(settings, idOfSubtask);
  if (idOfSubtask !== null && !subtask) throw new InputError(`This task has no subtask ${idOfSubtask}.`);
  removeSession(settings, sessionId);
  settings.notSessions = without(settings.notSessions, sessionId);
  const place = subtask || settings;
  place.sessions = [...list(place.sessions), sessionId];
};

const changeUnlinkedSession = sessionId => settings => {
  readSessionId(sessionId);
  removeSession(settings, sessionId);
  settings.notSessions = [...without(settings.notSessions, sessionId), sessionId];
};

// ---------- saving ----------

function changeTaskSettings(workspace, taskKey, change) {
  changeJson(path.join(workspace.folder, 'tasks.json'), content => {
    content.tasks = content.tasks || {};
    const settings = structuredClone(settingsOf(content.tasks, taskKey));
    change(settings);
    content.tasks[taskKey] = settings;
  });
}

module.exports = {
  InputError, ConflictError, splitVersionOf, changeTaskSettings, changeDesktop, changeSplit, changeNotSplitReason, changeNote, changeLinkedSession, changeUnlinkedSession
};
