const fs = require('fs/promises');
const path = require('path');
const { readFileSync } = require('fs');

const COCKPIT_DIR = path.join(__dirname, '..', '..', 'user_data', 'cockpit');

// Not in the background: a change of the same file (jsonFiles.js) would wait for the end of this reading and block it at the same time
async function readJson(filePath) {
  const content = readFileSync(filePath, 'utf8');
  return JSON.parse(content.replace(/^﻿/, ''));
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function listWorkspaceIds(cockpitDir) {
  const entries = await fs.readdir(cockpitDir, { withFileTypes: true }).catch(() => []);
  const folders = entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
  const hasConfig = await Promise.all(folders.map(name => exists(path.join(cockpitDir, name, 'workspace.json'))));
  return folders.filter((name, index) => hasConfig[index]);
}

async function listWorkspaces(cockpitDir) {
  const ids = await listWorkspaceIds(cockpitDir);
  return Promise.all(ids.map(async id => {
    const config = await readJson(path.join(cockpitDir, id, 'workspace.json')).catch(() => ({}));
    return { id, name: config.name || id };
  }));
}

// The id comes from a URL. It is only compared with real folder names and never used as a path itself.
async function findWorkspaceId(cockpitDir, requestedId) {
  return (await listWorkspaceIds(cockpitDir)).find(id => id === requestedId) || null;
}

async function readWorkspaceConfig(cockpitDir, id) {
  try {
    return await readJson(path.join(cockpitDir, id, 'workspace.json'));
  } catch (error) {
    throw new Error(`The file workspace.json of ${id} cannot be read: ${error.message}`);
  }
}

// The tasks are still useful without these files, so a broken one is reported instead of failing the whole answer.
async function readOptionalFile(cockpitDir, id, fileName, consequence) {
  try {
    const content = await readJson(path.join(cockpitDir, id, fileName));
    if (!content || typeof content !== 'object') throw new Error('Not an object');
    return { content, problem: null };
  } catch (error) {
    const isMissing = error.code === 'ENOENT';
    return { content: {}, problem: isMissing ? null : `${consequence} The file ${fileName} is damaged or is just being written.` };
  }
}

async function readPriorities(cockpitDir, id) {
  const { content, problem } = await readOptionalFile(cockpitDir, id, 'priorities.json',
    'Your priorities cannot be read, so the order below is wrong.');
  return { priorities: content, problem };
}

// What the user decided about a task: its desktop, subtasks and sessions
async function readTaskSettings(cockpitDir, id) {
  const { content, problem } = await readOptionalFile(cockpitDir, id, 'tasks.json',
    'The desktops, subtasks and sessions that you set by hand are missing below.');
  const settings = Object.entries(content.tasks || {}).filter(([, value]) => value && typeof value === 'object');
  return { taskSettings: Object.fromEntries(settings), problem };
}

// Which session reported a status for which task: { "<session id>": ["<task key>"] }
async function readReportedLinks(cockpitDir, id) {
  const { content, problem } = await readOptionalFile(cockpitDir, id, 'session-links.json',
    'Some Claude sessions may be missing below.');
  return { reportedLinks: content, problem };
}

module.exports = { COCKPIT_DIR, listWorkspaces, findWorkspaceId, readWorkspaceConfig, readPriorities, readTaskSettings, readReportedLinks };
