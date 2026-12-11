// Adds the task-status hooks and permissions to Claude Code's settings, or takes exactly these entries out again.
// node install.js [--apply | --remove] [--file <settings.json>]   Without --apply or --remove it only shows the changes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isDeepStrictEqual, parseArgs } = require('util');
const { COMMAND, toCommandPath } = require('./messages');

const HOOK_PATH = toCommandPath(path.join(__dirname, 'hook.js'));
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'];
// The file can be missing after a move or on another git branch. Then every session would show an error, so that is caught.
const HOOK_CODE = `try { require('${HOOK_PATH.replace(/'/g, "\\'")}') } catch {}`;
// With "args" Claude Code starts node directly. Without it, every hook would start a shell first.
const HOOK = { type: 'command', command: 'node', args: ['-e', HOOK_CODE], timeout: 10 };
const PERMISSIONS = [`Bash(${COMMAND} *)`, `PowerShell(${COMMAND} *)`];

const isOurHook = hook => Array.isArray(hook.args) && hook.args[hook.args.length - 1] === HOOK_CODE;
const isOurGroup = group => isDeepStrictEqual(group, { hooks: [HOOK] });

function removeEntries(settings) {
  const result = structuredClone(settings);
  for (const event of EVENTS) {
    const groups = result.hooks && result.hooks[event];
    if (!groups || !groups.some(group => (group.hooks || []).some(isOurHook))) continue;
    result.hooks[event] = groups
      .map(group => ({ ...group, hooks: (group.hooks || []).filter(hook => !isOurHook(hook)) }))
      .filter((group, index) => group.hooks.length > 0 || !(groups[index].hooks || []).some(isOurHook));
    if (!result.hooks[event].length) delete result.hooks[event];
    if (!Object.keys(result.hooks).length) delete result.hooks;
  }
  const allowed = result.permissions && result.permissions.allow;
  if (allowed && allowed.some(rule => PERMISSIONS.includes(rule))) {
    result.permissions.allow = allowed.filter(rule => !PERMISSIONS.includes(rule));
    if (!result.permissions.allow.length) delete result.permissions.allow;
    if (!Object.keys(result.permissions).length) delete result.permissions;
  }
  return result;
}

function isInstalled(settings) {
  const hooks = settings.hooks || {};
  const allowed = (settings.permissions && settings.permissions.allow) || [];
  return EVENTS.every(event => (hooks[event] || []).some(isOurGroup)) && PERMISSIONS.every(rule => allowed.includes(rule));
}

function addEntries(settings) {
  if (isInstalled(settings)) return settings;
  // Only some of our entries may be there
  const result = removeEntries(settings);
  result.hooks = result.hooks || {};
  for (const event of EVENTS) result.hooks[event] = [...(result.hooks[event] || []), { hooks: [HOOK] }];
  result.permissions = result.permissions || {};
  result.permissions.allow = [...(result.permissions.allow || []), ...PERMISSIONS];
  return result;
}

// ---------- the file ----------

function readSettings(filePath) {
  const text = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '{}\n';
  try {
    return { text, settings: JSON.parse(text.replace(/^\uFEFF/, '')) };
  } catch (error) {
    throw new Error(`${filePath} is not valid JSON, so nothing was changed: ${error.message}`);
  }
}

// Keeps the file's own indentation and line ends, so that only our lines differ
function formatLike(text, settings) {
  const [, indentation = '  '] = text.match(/^\uFEFF?\{\r?\n([ \t]+)/) || [];
  const formatted = JSON.stringify(settings, null, indentation) + (/\n$/.test(text) ? '\n' : '');
  return text.includes('\r\n') ? formatted.replace(/\n/g, '\r\n') : formatted;
}

function writeSettings(filePath, content) {
  if (fs.existsSync(filePath)) {
    const backup = `${filePath}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(filePath, backup, fs.constants.COPYFILE_EXCL);
    console.log(`Backup: ${backup}`);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  // Claude Code reads the file while sessions are open, so it must never see half of it
  const temporaryFile = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, content);
  fs.renameSync(temporaryFile, fs.existsSync(filePath) ? fs.realpathSync(filePath) : filePath);
}

function main() {
  const { values } = parseArgs({ options: { apply: { type: 'boolean' }, remove: { type: 'boolean' }, file: { type: 'string' } } });
  if (values.apply && values.remove) throw new Error('Use either --apply or --remove.');
  const filePath = path.resolve(values.file || path.join(os.homedir(), '.claude', 'settings.json'));
  const { text, settings } = readSettings(filePath);
  const changed = values.remove ? removeEntries(settings) : addEntries(settings);

  if (isDeepStrictEqual(changed, settings)) return console.log(`Nothing to change in ${filePath}.`);
  const isChanging = values.apply || values.remove;
  if (isChanging) writeSettings(filePath, formatLike(text, changed));

  const verb = values.remove ? 'Removed from' : values.apply ? 'Added to' : 'Would be added to';
  console.log(`${verb} ${filePath}:`);
  EVENTS.forEach(event => console.log(`  hooks.${event}: ${HOOK.command} ${HOOK.args.join(' ')}`));
  PERMISSIONS.forEach(rule => console.log(`  permissions.allow: ${rule}`));
  if (!isChanging) console.log('Nothing was changed. Run it again with --apply to do it.');
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
