// Tells the pages when a status, link, setting or priority changed, no matter which process wrote it.
const fs = require('fs');
const { COCKPIT_DIR } = require('./workspaceFiles');

const AT_MOST_EVERY_MS = 1000;
// One change often touches several files
const COLLECT_MS = 100;
const SHOWN_ON_PAGES = /^([^\\/]+)[\\/](?:status[\\/][^\\/]+\.jsonl|(?:tasks|priorities|session-links|review-notes)\.json)$/;

function watchWorkFiles({ cockpitDir = COCKPIT_DIR, broadcast }) {
  // Somebody who does not use the work pages has no such folder
  if (!fs.existsSync(cockpitDir)) return () => {};
  const timers = new Map();
  const sentAt = new Map();

  function announce(workspace) {
    if (timers.has(workspace)) return;
    const wait = Math.max(COLLECT_MS, (sentAt.get(workspace) || 0) + AT_MOST_EVERY_MS - Date.now());
    timers.set(workspace, setTimeout(() => {
      timers.delete(workspace);
      sentAt.set(workspace, Date.now());
      broadcast({ type: 'work-changed', workspace });
    }, wait));
  }

  const watcher = fs.watch(cockpitDir, { recursive: true }, (event, fileName) => {
    const changed = (fileName || '').match(SHOWN_ON_PAGES);
    if (changed) announce(changed[1]);
  });
  watcher.on('error', error => console.error('Changes of the work files are not noticed any more:', error.message));

  return function stop() {
    watcher.close();
    timers.forEach(timer => clearTimeout(timer));
  };
}

module.exports = { watchWorkFiles };
