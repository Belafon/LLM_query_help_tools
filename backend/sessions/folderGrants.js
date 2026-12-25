// Which folders a new session would open to Claude for the first time, and adding them to the library when the user
// confirmed them. The runner allows a folder outside the workspaces only when the user added it to the library
// (claude-runner/allowedFolders.js), so a start must never widen that silently: the form shows these folders first,
// and a start that fails takes back exactly what it added.
const { InputError } = require('../work/taskSettings');
const { requireFolder, findFolder } = require('./library');
const { addReference, confirmReference } = require('./libraryChanges');
const { sameReference } = require('./references');

// `cwd` (or null) and `additionalDirectories` are full paths of existing folders. `isAllowedFolder` is the runner's
// rule and `whyNeverAllowed` the guard of folderGuard.js. Returns { grants: [{ path, isWorkFolder }],
// refused: [{ path, reason }] }: the folders that the runner does not allow yet, and those of them that it never may.
async function findGrants({ cwd, additionalDirectories, isAllowedFolder, whyNeverAllowed }) {
  const candidates = [...(cwd ? [{ path: cwd, isWorkFolder: true }] : []), ...additionalDirectories.map(folder => ({ path: folder, isWorkFolder: false }))];
  const allowed = await Promise.all(candidates.map(({ path, isWorkFolder }) => isAllowedFolder(path, { isAdditional: !isWorkFolder })));
  const grants = candidates.filter((candidate, index) => !allowed[index]);
  const refused = grants.map(({ path }) => ({ path, reason: whyNeverAllowed(path) })).filter(({ reason }) => reason);
  return { grants, refused };
}

const describePaths = grants => grants.map(({ path }) => path).join(', ');

// A start does not replace the work folder that the user set for the library folder
function requireNoOtherWorkFolder(folder, grants) {
  const work = grants.find(({ isWorkFolder }) => isWorkFolder);
  const own = work && folder.references.find(({ kind, isWorkFolder, addedBy }) => kind === 'folder' && isWorkFolder && addedBy === 'user');
  if (own && !sameReference(own, { kind: 'folder', value: work.path })) {
    throw new InputError(`Claude may not work in ${work.path} yet. Make it the work folder of this folder first ("New sessions start here"), or start in ${own.value}.`);
  }
}

// Throws when the start may not add the grants: outside the library, over the folder's own work folder, or without
// the user's confirmation in the form (`allowFolders` true)
function requireConfirmedGrants(folder, grants, allowFolders) {
  if (!grants.length) return;
  if (!folder) throw new InputError('Claude may not work in these folders yet. Start the session from a folder of the library, so that they are added to it.');
  requireNoOtherWorkFolder(folder, grants);
  if (allowFolders !== true) throw new InputError(`Claude may not work in ${describePaths(grants)} yet. Confirm it in the form first.`);
}

const flagsOf = reference => ({ addedBy: reference.addedBy, isWorkFolder: reference.isWorkFolder });

// Adds the grants as the user's folder references, or confirms the ones that are there already. Returns what it
// changed: [{ referenceId, before }], `before` null for a reference it added, else the flags it had before.
function confirmGrants(library, folderId, grants, whyNeverAllowed) {
  const folder = requireFolder(library, folderId);
  requireNoOtherWorkFolder(folder, grants);
  const before = new Map(folder.references.map(reference => [reference.id, flagsOf(reference)]));
  for (const { path, isWorkFolder } of grants) {
    const existing = folder.references.find(reference => sameReference(reference, { kind: 'folder', value: path }));
    if (existing) confirmReference(folder, existing, { isWorkFolder, whyNeverAllowed });
    else addReference(library, folder.id, { kind: 'folder', value: path, repo: null }, { isWorkFolder, addedBy: 'user', whyNeverAllowed });
  }
  return folder.references
    .filter(reference => !before.has(reference.id) || JSON.stringify(before.get(reference.id)) !== JSON.stringify(flagsOf(reference)))
    .map(reference => ({ referenceId: reference.id, before: before.get(reference.id) || null }));
}

// Takes back what confirmGrants changed: removes the references it added and gives the others their flags back
function rollBackGrants(library, folderId, changes) {
  const folder = findFolder(library, folderId);
  if (!folder) return;
  for (const { referenceId, before } of changes) {
    const reference = folder.references.find(({ id }) => id === referenceId);
    if (!reference) continue;
    if (before) Object.assign(reference, before);
    else folder.references.splice(folder.references.indexOf(reference), 1);
  }
}

module.exports = { findGrants, requireConfirmedGrants, confirmGrants, rollBackGrants };
