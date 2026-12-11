// Paths come from git, Git Bash, Windows and config files, so they are compared in one common form.
function normalizePath(value) {
  return value.replace(/\\/g, '/').replace(/^\/([A-Za-z])(?=\/|$)/, '$1:').replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase();
}

// Project2 is not inside Project, so whole folder names are compared
function isInside(value, folder) {
  const [inner, outer] = [normalizePath(value), normalizePath(folder)];
  return inner === outer || inner.startsWith(`${outer}/`);
}

module.exports = { normalizePath, isInside };
