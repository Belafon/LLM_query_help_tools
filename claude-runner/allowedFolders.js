// Claude may only run in the desktop folders of the workspaces and in copies of their repos.
// The folder with the shared skills can only be given to a session in addition.
const fs = require('fs');
const path = require('path');
const { listWorkspaces, readWorkspaceConfig } = require('../backend/work/workspaceFiles');
const { listEntries } = require('../backend/work/copiesOnDisk');
const { repoNameByRemoteUrl } = require('../backend/work/taskModel');
const { isInside } = require('../backend/work/folderPaths');

async function readConfigs(cockpitDir) {
  const workspaces = await listWorkspaces(cockpitDir);
  // A damaged file must not block the other workspaces
  const configs = await Promise.all(workspaces.map(({ id }) => readWorkspaceConfig(cockpitDir, id).catch(() => null)));
  return configs.filter(Boolean);
}

async function isInRepoCopy(folder, { copyFolders = [], repos = [] }) {
  const parents = copyFolders.filter(parent => isInside(folder, parent));
  const { copies } = await listEntries(parents);
  return copies.some(copy => isInside(folder, copy.path) && repoNameByRemoteUrl(copy.remoteUrl, repos));
}

function isExistingFolder(folder) {
  return fs.promises.stat(folder).then(stats => stats.isDirectory(), () => false);
}

function createFolderCheck(cockpitDir) {
  return async function isAllowedFolder(value, { isAdditional = false } = {}) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) return false;
    // Resolves ".." first, so that a path cannot leave an allowed folder
    const folder = path.resolve(value);
    if (!await isExistingFolder(folder)) return false;
    const configs = await readConfigs(cockpitDir);
    if (configs.some(({ desktops = [] }) => desktops.some(desktop => isInside(folder, desktop.folder)))) return true;
    if (isAdditional && configs.some(({ skillsFolder }) => skillsFolder && isInside(folder, skillsFolder))) return true;
    return (await Promise.all(configs.map(config => isInRepoCopy(folder, config)))).some(Boolean);
  };
}

module.exports = { createFolderCheck };
