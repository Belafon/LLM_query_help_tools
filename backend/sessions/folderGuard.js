// Folders where Claude may never work, whatever the library or the page says, because a session there could read or
// change far more than one piece of work needs: a whole drive, the home folder, Claude's own settings and this app's
// own data. Network paths are refused too: opening one reaches another computer.
// Used by the Sessions page before it lets the user grant a folder, and by the runner (claude-runner/allowedFolders.js)
// for the folders of the library, so that a damaged or hand-edited library.json cannot grant them either.
const os = require('os');
const path = require('path');
const { COCKPIT_DIR } = require('../work/workspaceFiles');
const { claudeConfigDir } = require('../work/claudeSessions');

const isWindows = () => process.platform === 'win32';

// \\server\share and //server/share
const isNetworkPath = value => typeof value === 'string' && /^[\\/]{2}/.test(value);

// One form for comparing: full, without a slash at the end, and on Windows with forward slashes and in lower case.
// Linux folders that differ only in case are different folders.
function folderKey(value) {
  const resolved = path.resolve(value);
  const key = isWindows() ? resolved.replace(/\\/g, '/').toLowerCase() : resolved;
  return key.replace(/\/+$/, '');
}

// Whole folder names are compared, so Project2 is not inside Project
function isInsideFolder(value, folder) {
  const [inner, outer] = [folderKey(value), folderKey(folder)];
  return inner === outer || inner.startsWith(`${outer}/`);
}

const isTopOfDrive = folder => path.parse(folder).root === folder;

// Why Claude may never work in `value`, in plain words, or null when nothing speaks against it.
// `cockpitDir` is the folder of the app's data that the caller uses; the app's own user_data/cockpit is refused too.
function whyNeverAllowed(value, { cockpitDir = COCKPIT_DIR, configDir = claudeConfigDir(), homeDir = os.homedir() } = {}) {
  if (typeof value !== 'string' || !value) return 'A folder must be given as a full path.';
  if (isNetworkPath(value)) return `${value} is a network folder. Claude may only work in folders on this PC.`;
  if (!path.isAbsolute(value)) return `${value} is not a full path.`;
  const folder = path.resolve(value);
  if (isNetworkPath(folder)) return `${folder} is a network folder. Claude may only work in folders on this PC.`;
  if (isTopOfDrive(folder)) {
    return isWindows() ? `${folder} is a whole drive. Claude may not work in a whole drive.` : `${folder} is the top of the whole system. Claude may not work there.`;
  }
  if (isInsideFolder(homeDir, folder)) {
    return isInsideFolder(folder, homeDir) ? `${folder} is your home folder. Claude may not work in all of it.` : `${folder} contains your home folder. Claude may not work there.`;
  }
  if (isInsideFolder(folder, configDir)) return `${folder} is in Claude's own folder of settings and sessions. Claude may not work there.`;
  if ([cockpitDir, COCKPIT_DIR].some(dataDir => isInsideFolder(folder, dataDir))) return `${folder} is in the folder of this app's own data. Claude may not work there.`;
  return null;
}

module.exports = { whyNeverAllowed, isInsideFolder, isNetworkPath };
