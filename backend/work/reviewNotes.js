// The user's own labels on the Reviews page. The key of a change is not stable: it changes when one of its PRs is merged
// or joins another change. So a label is saved with every PR of the change, in review-notes.json of the workspace.
const path = require('path');
const { changeJson, readJson } = require('./jsonFiles');
const { noteOf, noteColorOf } = require('./taskKeys');
const { InputError, changeNote } = require('./taskSettings');

const FILE_NAME = 'review-notes.json';
const MAX_PULL_REQUESTS = 100;

const isObject = value => Boolean(value) && typeof value === 'object';

// The labels by PR id. A damaged file must not hide the PRs, so the page gets a sentence about it.
function readReviewNotes(folder) {
  try {
    const { pullRequests } = readJson(path.join(folder, FILE_NAME)) || {};
    return { notes: isObject(pullRequests) ? pullRequests : {}, problem: null };
  } catch {
    return { notes: {}, problem: `The file ${FILE_NAME} cannot be read, so your labels are missing.` };
  }
}

// The label of a change. PRs that had different labels before they came together show all of them.
function findReviewNote(notes, pullRequestIds) {
  const labelled = pullRequestIds.map(id => notes[id]).filter(entry => isObject(entry) && noteOf(entry));
  return { note: [...new Set(labelled.map(noteOf))].join('\n'), noteColor: noteColorOf(labelled[0] || {}) };
}

function saveReviewNote({ folder }, { pullRequestIds, note, noteColor }) {
  const areIds = Array.isArray(pullRequestIds) && pullRequestIds.length > 0 && pullRequestIds.length <= MAX_PULL_REQUESTS
    && pullRequestIds.every(id => Number.isInteger(id) && id > 0);
  if (!areIds) throw new InputError('"pullRequestIds" must be the numbers of the pull requests.');
  const change = changeNote(note, noteColor);
  changeJson(path.join(folder, FILE_NAME), content => {
    const pullRequests = isObject(content.pullRequests) ? content.pullRequests : {};
    for (const id of pullRequestIds) {
      const entry = isObject(pullRequests[id]) ? { ...pullRequests[id] } : {};
      change(entry);
      if (entry.note) pullRequests[id] = entry;
      else delete pullRequests[id];
    }
    content.pullRequests = pullRequests;
  });
}

module.exports = { readReviewNotes, findReviewNote, saveReviewNote };
