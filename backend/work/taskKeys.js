// The key of a task, for example 4351, or 4346+4345 for tasks that are done together. The pages and the hooks both use this.
// The key of one piece of work changes when its tasks are joined or split, so saved things are found by a shared number.
const GROUP_NAMES = ['active', 'notStarted', 'waiting', 'parked'];
const TASK_KEY = /^\d+(\+\d+)*$/;

const list = value => (Array.isArray(value) ? value : []);

const isTaskKey = value => TASK_KEY.test(value);
const keyOf = ids => ids.join('+');
const idsOf = key => key.split('+').map(Number);

function sharesNumber(key, otherKey) {
  const ids = idsOf(key);
  return idsOf(otherKey).some(id => ids.includes(id));
}

function groupOfState(state, stateGroups = {}) {
  return GROUP_NAMES.find(name => (stateGroups[name] || []).includes(state)) || 'active';
}

// Returns lists of items. Items that are done together are in one list when all are known and in the same group.
function joinItems(items, doneTogether, groupOf) {
  const itemById = new Map(items.map(item => [item.id, item]));
  const joinedIds = new Set();
  const joined = [];
  for (const ids of list(doneTogether).filter(Array.isArray)) {
    const members = [...new Set(ids.map(Number))].map(id => itemById.get(id));
    const canJoin = members.length > 1
      && members.every(item => item && !joinedIds.has(item.id))
      && new Set(members.map(groupOf)).size === 1;
    if (!canJoin) continue;
    members.forEach(item => joinedIds.add(item.id));
    joined.push(members);
  }
  return [...joined, ...items.filter(item => !joinedIds.has(item.id)).map(item => [item])];
}

// The user's own label of a task. tasks.json can be written by hand, so it can be anything.
const noteOf = settings => (typeof settings.note === 'string' ? settings.note.trim() : '');

// The page has a look for each of them (WorkPage.css). The first one is for a label without a colour.
const NOTE_COLORS = ['purple', 'pink', 'red', 'orange', 'green', 'blue', 'gray'];
const noteColorOf = settings => (NOTE_COLORS.includes(settings.noteColor) ? settings.noteColor : NOTE_COLORS[0]);

// What the user set for a task in tasks.json. Settings of an older key count until the current key has its own.
function settingsOf(taskSettings, key) {
  if (taskSettings[key]) return taskSettings[key];
  const older = Object.keys(taskSettings).filter(other => isTaskKey(other) && sharesNumber(other, key)).map(other => taskSettings[other] || {});
  if (older.length < 2) return older[0] || {};
  const all = name => [...new Set(older.flatMap(settings => list(settings[name])))];
  const notes = [...new Set(older.map(noteOf).filter(Boolean))];
  return {
    ...Object.assign({}, ...older), sessions: all('sessions'), notSessions: all('notSessions'), ...(notes.length ? { note: notes.join('\n') } : {})
  };
}

const subtasksOf = settings => list(settings.split && settings.split.subtasks).filter(subtask => subtask && typeof subtask === 'object');

// tasks.json can be written by hand, without ids
const subtaskId = (subtask, index) => String(subtask.id || index + 1);

const findSubtask = (settings, id) => subtasksOf(settings).find((subtask, index) => subtaskId(subtask, index) === String(id));

module.exports = { GROUP_NAMES, isTaskKey, keyOf, idsOf, sharesNumber, groupOfState, joinItems, noteOf, NOTE_COLORS, noteColorOf, settingsOf, subtasksOf, subtaskId, findSubtask };
