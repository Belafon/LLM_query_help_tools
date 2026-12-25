// What the Sessions page needs from the work pages' files: the workspaces, their tasks and which session works on
// which task, their DevOps address and repos. Only local files are read, never DevOps.
const fs = require('fs');
const path = require('path');
const { readJson } = require('../work/jsonFiles');
const { idsOf, sharesNumber } = require('../work/taskKeys');
const { readTasks } = require('../taskStatus/workspaces');
const { isLinkedByHand, isRefused } = require('../taskStatus/sessionLinks');

function readWorkspace(cockpitDir, id) {
  const folder = path.join(cockpitDir, id);
  try {
    const config = readJson(path.join(folder, 'workspace.json'));
    if (!config || typeof config !== 'object') return null;
    return { id, folder, config, tasks: readTasks({ folder, config }), links: readJson(path.join(folder, 'session-links.json')) || {} };
  } catch {
    // A damaged file of one workspace must not hide the library
    return null;
  }
}

function listWorkspaceIds(cockpitDir) {
  try {
    return fs.readdirSync(cockpitDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.existsSync(path.join(cockpitDir, entry.name, 'workspace.json')))
      .map(entry => entry.name);
  } catch {
    return [];
  }
}

// Task numbers of one project lie close together. Years, ports and PR numbers outside them are not tasks.
function createTaskNumberCheck(workspaces) {
  const ids = workspaces.flatMap(({ tasks }) => [...tasks.keys()].flatMap(idsOf));
  if (!ids.length) return () => true;
  const [lowest, highest] = [Math.min(...ids), Math.max(...ids)];
  return number => number >= lowest && number <= highest;
}

// The task a session works on, as the work pages know it: linked by hand, or by its own status reports.
// An open task wins over a finished one.
function createLinkFinder(workspaces) {
  return function findLinkedTask(sessionId) {
    const found = [];
    for (const workspace of workspaces) {
      const reported = Array.isArray(workspace.links[sessionId]) ? workspace.links[sessionId] : [];
      for (const task of workspace.tasks.values()) {
        const isLinked = isLinkedByHand(task, sessionId) || (reported.some(key => sharesNumber(key, task.key)) && !isRefused(task, sessionId));
        if (isLinked) found.push({ workspace, task });
      }
    }
    const [best] = found.sort((a, b) => Number(b.task.isOpen) - Number(a.task.isOpen));
    return best ? { workspace: best.workspace.id, key: best.task.key, desktop: best.task.settings.desktop || null } : null;
  };
}

// URL templates with {id}. A PR needs its repo and project for the address, so its link goes through the backend,
// which looks the PR up in DevOps (only reading) and forwards to it.
function devopsTemplates(workspaces, pullRequestRedirect) {
  const withDevops = workspaces.find(({ config }) => config.devops && typeof config.devops.url === 'string');
  if (!withDevops) return null;
  return { workItemUrl: `${withDevops.config.devops.url.replace(/\/+$/, '')}/_workitems/edit/{id}`, pullRequestUrl: pullRequestRedirect };
}

function readCockpitFacts(cockpitDir) {
  const workspaces = listWorkspaceIds(cockpitDir).map(id => readWorkspace(cockpitDir, id)).filter(Boolean);
  const configs = workspaces.map(({ config }) => config);
  return {
    workspaces,
    isTaskNumber: createTaskNumberCheck(workspaces),
    findLinkedTask: createLinkFinder(workspaces),
    repos: configs.flatMap(config => (Array.isArray(config.repos) ? config.repos : [])),
    desktopFolders: configs.flatMap(config => (Array.isArray(config.desktops) ? config.desktops : []).map(desktop => desktop.folder).filter(Boolean)),
    // Claude must not see the DevOps tokens
    secretNames: configs.map(config => config.devops && config.devops.tokenEnvironmentVariable).filter(Boolean),
    devopsConfig: (configs.find(config => config.devops && config.devops.url) || {}).devops || null,
    devopsTemplates: pullRequestRedirect => devopsTemplates(workspaces, pullRequestRedirect)
  };
}

module.exports = { readCockpitFacts };
