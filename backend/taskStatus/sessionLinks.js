// Which session works on which task: session-links.json, corrected by what the user decided in tasks.json.
// A task that a prompt only mentions is kept apart from that, in session-mentions.json.
const path = require('path');
const { readJson, changeJson } = require('../work/jsonFiles');
const { sharesNumber, subtasksOf } = require('../work/taskKeys');

const KEEP_MENTIONS_MS = 30 * 24 * 60 * 60 * 1000;

const linksFile = workspace => path.join(workspace.folder, 'session-links.json');
const mentionsFile = workspace => path.join(workspace.folder, 'session-mentions.json');

const isLinkedByHand = (task, sessionId) =>
  [task.settings, ...subtasksOf(task.settings)].some(({ sessions = [] }) => sessions.includes(sessionId));

const isRefused = (task, sessionId) => (task.settings.notSessions || []).includes(sessionId);

// ---------- links ----------

const readLinks = workspace => readJson(linksFile(workspace)) || {};

function linkSession(workspace, sessionId, taskKey) {
  changeJson(linksFile(workspace), links => {
    links[sessionId] = [...new Set([...(links[sessionId] || []), taskKey])];
  });
}

function unlinkSession(workspace, sessionId, taskKey) {
  changeJson(linksFile(workspace), links => {
    links[sessionId] = (links[sessionId] || []).filter(key => !sharesNumber(key, taskKey));
    if (!links[sessionId].length) delete links[sessionId];
  });
}

// Links keep the key from the day they were made. The task may have been joined or split since then.
function findLinkedTasks(workspace, tasks, sessionId) {
  const keys = readLinks(workspace)[sessionId] || [];
  return [...tasks.values()].filter(task => isLinkedByHand(task, sessionId)
    || (keys.some(key => sharesNumber(key, task.key)) && !isRefused(task, sessionId)));
}

// ---------- mentions ----------

// Returns { tasks: [key], isAsked } or null
const readMention = (workspace, sessionId) => (readJson(mentionsFile(workspace)) || {})[sessionId] || null;

function saveMention(workspace, sessionId, mention) {
  const now = Date.now();
  changeJson(mentionsFile(workspace), mentions => {
    for (const [id, { at }] of Object.entries(mentions)) if (now - Date.parse(at) > KEEP_MENTIONS_MS) delete mentions[id];
    mentions[sessionId] = { ...mention, at: new Date(now).toISOString() };
  });
}

module.exports = { linkSession, unlinkSession, findLinkedTasks, isLinkedByHand, isRefused, readMention, saveMention };
