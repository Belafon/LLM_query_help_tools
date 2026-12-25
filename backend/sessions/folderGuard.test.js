// Run: node --test backend/sessions/folderGuard.test.js
// Folders where Claude may never work. Only paths are compared, nothing on disk is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { COCKPIT_DIR } = require('../work/workspaceFiles');
const { whyNeverAllowed, isInsideFolder, isNetworkPath } = require('./folderGuard');
const { createTempDir } = require('./testSessions');

test('a whole drive, the home folder and the folders above it are never allowed', () => {
  const home = path.resolve(os.homedir());
  const top = path.parse(home).root;
  assert.equal(whyNeverAllowed(home), `${home} is your home folder. Claude may not work in all of it.`);
  assert.equal(whyNeverAllowed(`${home}${path.sep}`), `${home} is your home folder. Claude may not work in all of it.`);
  // With /root as the home folder its parent is the top, which has its own reason
  if (path.dirname(home) !== top) assert.equal(whyNeverAllowed(path.dirname(home)), `${path.dirname(home)} contains your home folder. Claude may not work there.`);
  assert.equal(whyNeverAllowed(top), process.platform === 'win32'
    ? `${top} is a whole drive. Claude may not work in a whole drive.`
    : '/ is the top of the whole system. Claude may not work there.');
  // ".." is resolved first, so it cannot climb to the home folder
  assert.match(whyNeverAllowed(path.join(home, 'Sources', '..')), /is your home folder/);
  // Folders inside the home folder are fine
  assert.equal(whyNeverAllowed(path.join(home, 'Sources', 'Project')), null);
});

test('Claude\'s own folder and the app\'s data are never allowed, the app\'s repo is', t => {
  const root = createTempDir(t, 'guard-');
  const options = { cockpitDir: path.join(root, 'cockpit'), configDir: path.join(root, 'claude') };
  assert.match(whyNeverAllowed(path.join(root, 'claude'), options), /is in Claude's own folder of settings and sessions\. Claude may not work there\.$/);
  assert.match(whyNeverAllowed(path.join(root, 'claude', 'projects'), options), /Claude's own folder/);
  assert.equal(whyNeverAllowed(path.join(root, 'claude2'), options), null);
  assert.equal(whyNeverAllowed(path.join(root, 'cockpit', 'ws'), options), `${path.join(root, 'cockpit', 'ws')} is in the folder of this app's own data. Claude may not work there.`);
  // The app's own user_data/cockpit counts also when another one is in use, but not the rest of its repo
  assert.match(whyNeverAllowed(path.join(COCKPIT_DIR, 'sessions'), options), /app's own data/);
  assert.equal(whyNeverAllowed(path.resolve(COCKPIT_DIR, '..', '..'), options), null);
  // Without options: ~/.claude or CLAUDE_CONFIG_DIR
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  assert.match(whyNeverAllowed(path.join(configDir, 'skills')), /Claude's own folder/);
});

test('network paths and paths that are not full are never allowed', () => {
  for (const value of ['\\\\server\\share\\work', '//server/share/work']) {
    assert.equal(isNetworkPath(value), true);
    assert.equal(whyNeverAllowed(value), `${value} is a network folder. Claude may only work in folders on this PC.`);
  }
  assert.equal(whyNeverAllowed(path.join('relative', 'work')), `${path.join('relative', 'work')} is not a full path.`);
  assert.equal(whyNeverAllowed(null), 'A folder must be given as a full path.');
  assert.equal(isNetworkPath(path.join(os.tmpdir(), 'x')), false);
});

test('paths are compared without regard to case on Windows only, and by whole folder names', t => {
  const root = createTempDir(t, 'guard-case-');
  const homeDir = path.join(root, 'Home');
  const otherCase = path.join(root, 'HOME');
  assert.equal(whyNeverAllowed(otherCase, { homeDir }) !== null, process.platform === 'win32');
  assert.equal(isInsideFolder(path.join(root, 'project', 'src'), path.join(root, 'Project')), process.platform === 'win32');
  assert.equal(isInsideFolder(path.join(root, 'Project2'), path.join(root, 'Project')), false);
  assert.equal(isInsideFolder(path.join(root, 'Project'), path.join(root, 'Project')), true);
  assert.equal(isInsideFolder(root, path.parse(root).root), true);
});
