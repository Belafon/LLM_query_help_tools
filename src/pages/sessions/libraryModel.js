import { DONE, UNSORTED } from './sessionsAddress';

// The same limits as the backend checks, so that the page can say what is wrong before it sends anything
export const MAX_DEPTH = 6;
export const MAX_NAME_LENGTH = 80;
/** The target of a folder that is moved to the top level. */
export const TOP_LEVEL = null;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Natural and case-insensitive: "Task 2" before "Task 10". */
export const compareNames = (a, b) => collator.compare(a || '', b || '');

const timeOf = value => Date.parse(value || '') || 0;

export const newestFirst = (a, b) => timeOf(b.lastActivityAt) - timeOf(a.lastActivityAt);

const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

function createNode(folder) {
  return {
    id: folder.id,
    folder,
    parentId: null,
    depth: 0,
    isDone: Boolean(folder.doneAt),
    isInDone: false,
    children: [],
    sessions: [],
    count: 0,
    hasWorking: false,
    hasWaiting: false,
    lastActivityAt: null,
  };
}

/**
 * The parent of every folder that has a usable one. A missing parent puts the folder on the top level. Links are
 * made in the order of the list; a link that would close a loop is left out, so its folder stands on the top level.
 */
function linkParents(folders, foldersById) {
  const parentOf = new Map();
  folders.forEach(folder => {
    const { parentId } = folder;
    if (!parentId || !foldersById.has(parentId)) return;
    for (let id = parentId; id; id = parentOf.get(id)) if (id === folder.id) return;
    parentOf.set(folder.id, parentId);
  });
  return parentOf;
}

/**
 * A done subfolder of a current folder is shown under "Done", so the current folder does not count it. Inside a done
 * folder everything counts: it is all finished work.
 */
function countSubtree(node, depth, isInDone) {
  node.depth = depth;
  node.isInDone = isInDone || node.isDone;
  node.sessions.sort(newestFirst);
  node.children.sort((a, b) => compareNames(a.folder.name, b.folder.name));
  node.count = node.sessions.length;
  node.hasWorking = node.sessions.some(session => session.isWorking);
  node.hasWaiting = node.sessions.some(session => session.isWaiting);
  node.lastActivityAt = node.sessions[0]?.lastActivityAt || null;
  node.children.forEach(child => {
    countSubtree(child, depth + 1, node.isInDone);
    if (child.isDone && !node.isInDone) return;
    node.count += child.count;
    node.hasWorking = node.hasWorking || child.hasWorking;
    node.hasWaiting = node.hasWaiting || child.hasWaiting;
    if (timeOf(child.lastActivityAt) > timeOf(node.lastActivityAt)) node.lastActivityAt = child.lastActivityAt;
  });
}

/**
 * The library as a tree. Returns { roots, byId, unsorted, sessionsById, doneRoots }.
 * A node is { id, folder, parentId, depth, isDone, isInDone, children, sessions, count, hasWorking, hasWaiting,
 * lastActivityAt }: "sessions" are its own sessions, newest first; "count", the dots and the last activity include
 * its subfolders, except done subfolders of a current folder. "isDone": the user marked it as done; "isInDone": it or
 * a folder above it is done. "roots" and "children" hold all folders, done or not, because names must differ from all.
 * "doneRoots" are the done folders that are not inside another done folder, the newest done first: the "Done" group.
 * Folders are sorted by name. A session of a folder that does not exist is not sorted.
 */
export function buildTree(folders = [], sessions = []) {
  const foldersById = new Map(folders.map(folder => [folder.id, folder]));
  const byId = new Map(folders.map(folder => [folder.id, createNode(folder)]));
  const parentOf = linkParents(folders, foldersById);
  const roots = [];
  byId.forEach(node => {
    node.parentId = parentOf.get(node.id) || null;
    if (node.parentId) byId.get(node.parentId).children.push(node);
    else roots.push(node);
  });

  const unsorted = [];
  const sessionsById = new Map();
  sessions.forEach(session => {
    sessionsById.set(session.id, session);
    const node = session.folderId && byId.get(session.folderId);
    if (node) node.sessions.push(session);
    else unsorted.push(session);
  });
  unsorted.sort(newestFirst);
  roots.sort((a, b) => compareNames(a.folder.name, b.folder.name));
  roots.forEach(node => countSubtree(node, 0, false));
  const doneRoots = [...byId.values()]
    .filter(node => node.isDone && !(node.parentId && byId.get(node.parentId).isInDone))
    .sort((a, b) => timeOf(b.folder.doneAt) - timeOf(a.folder.doneAt) || compareNames(a.folder.name, b.folder.name));
  return { roots, byId, unsorted, sessionsById, doneRoots };
}

/** The subfolders that are shown under the folder: in a current folder its current ones, in a done folder all. */
export const shownChildren = node => (node.isInDone ? node.children : node.children.filter(child => !child.isDone));

/** The done subfolders of a current folder. They are shown apart, under "Done". */
export const doneChildrenOf = node => (node.isInDone ? [] : node.children.filter(child => child.isDone));

/** The top folders that are not done. */
export const currentRoots = tree => tree.roots.filter(node => !node.isDone);

/** The folder itself or the nearest folder above it that is marked as done, or null. */
export function doneNodeOf(byId, id) {
  for (let node = byId.get(id); node; node = node.parentId ? byId.get(node.parentId) : null) if (node.isDone) return node;
  return null;
}

/** The nodes from the top level down to the folder itself. Empty for an unknown id. */
export function pathOf(byId, id) {
  const path = [];
  for (let node = byId.get(id); node; node = node.parentId ? byId.get(node.parentId) : null) path.unshift(node);
  return path;
}

export const describePath = (byId, id) => pathOf(byId, id).map(node => node.folder.name).join(' › ');

/** True for the folder "ancestorId" itself and for every folder below it. */
export function isInSubtree(byId, id, ancestorId) {
  return pathOf(byId, id).some(node => node.id === ancestorId);
}

/** 1 for a folder without subfolders. */
export const heightOf = node => 1 + Math.max(0, ...node.children.map(heightOf));

/** All sessions of the folder and its subfolders, newest first. */
export function sessionsInSubtree(node) {
  const all = [...node.sessions];
  node.children.forEach(child => all.push(...sessionsInSubtree(child)));
  return all.sort(newestFirst);
}

export function childrenOf(tree, parentId) {
  return parentId ? tree.byId.get(parentId)?.children || [] : tree.roots;
}

/** Says what is wrong with a folder name among its siblings, or returns ''. "ownId" is the folder that is renamed. */
export function findNameProblem(name, siblings, ownId = null) {
  const trimmed = name.trim();
  if (!trimmed) return 'Write a name.';
  if (trimmed.length > MAX_NAME_LENGTH) return `Shorten the name to ${MAX_NAME_LENGTH} characters, it has ${trimmed.length}.`;
  if (siblings.some(node => node.id !== ownId && sameName(node.folder.name, trimmed))) return 'A folder with this name is here already.';
  return '';
}

function findSessionDropProblem(tree, ids, targetId) {
  const folderIdOf = id => {
    const session = tree.sessionsById.get(id);
    return session && tree.byId.has(session.folderId) ? session.folderId : UNSORTED;
  };
  if (targetId !== UNSORTED && !tree.byId.has(targetId)) return 'This folder does not exist any more.';
  if (ids.length && ids.every(id => folderIdOf(id) === targetId)) {
    return ids.length === 1 ? 'The session is here already.' : 'The sessions are here already.';
  }
  return '';
}

function findFolderDropProblem(tree, id, targetId) {
  const node = tree.byId.get(id);
  if (!node) return 'This folder does not exist any more.';
  if (targetId === UNSORTED) return 'Only sessions can be in “Not sorted yet”.';
  if (targetId === id) return 'A folder cannot go into itself.';
  const target = targetId === TOP_LEVEL ? null : tree.byId.get(targetId);
  if (targetId !== TOP_LEVEL && !target) return 'This folder does not exist any more.';
  if (target && isInSubtree(tree.byId, targetId, id)) return 'A folder cannot go into its own subfolder.';
  if (node.parentId === targetId) return 'The folder is here already.';
  const depth = (target ? target.depth + 1 : 0) + heightOf(node);
  if (depth > MAX_DEPTH) return `Folders can be at most ${MAX_DEPTH} levels deep.`;
  if (childrenOf(tree, targetId).some(other => other.id !== id && sameName(other.folder.name, node.folder.name))) {
    return `A folder named “${node.folder.name}” is there already.`;
  }
  return '';
}

/**
 * Says why the dragged thing cannot go there, or returns '' when it can. "drag" is { kind: 'sessions', ids } or
 * { kind: 'folder', id }. "targetId" is a folder id, UNSORTED, TOP_LEVEL for a folder, or DONE: a folder dropped
 * there is marked as done and keeps its place.
 */
export function findDropProblem(tree, drag, targetId) {
  if (!drag) return 'Nothing is dragged.';
  if (targetId === DONE) {
    if (drag.kind !== 'folder') return 'Only a folder can be marked as done. Move sessions into a folder.';
    const node = tree.byId.get(drag.id);
    if (!node) return 'This folder does not exist any more.';
    return node.isInDone ? 'This folder is done already.' : '';
  }
  if (drag.kind === 'sessions') return targetId === TOP_LEVEL ? 'Sessions must go into a folder.' : findSessionDropProblem(tree, drag.ids, targetId);
  if (drag.kind === 'folder') return findFolderDropProblem(tree, drag.id, targetId);
  return 'This cannot be dropped here.';
}

/**
 * Where new sessions of the folder start: the work folder of the folder or of its nearest parent, otherwise the
 * folder where its newest session ran. Returns { path, fromNode, isFromSession } or null. The backend decides the
 * same way for the form; this is for the card of the folder.
 */
export function findWorkFolder(byId, id) {
  const path = pathOf(byId, id);
  for (let index = path.length - 1; index >= 0; index -= 1) {
    // As in the backend: only a folder that the user confirmed as the work folder
    const reference = (path[index].folder.references || []).find(ref => ref.kind === 'folder' && ref.isWorkFolder && ref.addedBy === 'user');
    if (reference) return { path: reference.value, fromNode: path[index], isFromSession: false };
  }
  const node = byId.get(id);
  const newest = node && sessionsInSubtree(node).find(session => session.cwd);
  return newest ? { path: newest.cwd, fromNode: null, isFromSession: true } : null;
}

/** The folders as one list in the order of the tree, for pickers: [{ node, depth }]. */
export function flattenTree(roots) {
  const list = [];
  const add = node => {
    list.push(node);
    node.children.forEach(add);
  };
  roots.forEach(add);
  return list;
}

const SUGGESTION_KINDS = ['folder', 'task', 'pullRequest', 'branch'];

/**
 * What the sessions of a folder (with its subfolders) worked on and the folder does not have as a reference yet:
 * the folders where they ran, their tasks, PRs and branches. The most frequent first, at most "limit".
 * Returns [{ kind, value, count }]. "isSamePath" compares two paths.
 */
export function suggestReferences(node, isSamePath, limit = 12) {
  const found = new Map();
  const add = (kind, value) => {
    if (value == null || value === '') return;
    const text = String(value);
    const known = [...found.values()].find(item => item.kind === kind && (kind === 'folder' ? isSamePath(item.value, text) : item.value === text));
    if (known) known.count += 1;
    else found.set(`${kind}:${text}`, { kind, value: text, count: 1 });
  };
  sessionsInSubtree(node).forEach(session => {
    add('folder', session.cwd);
    (session.tasks || []).forEach(number => add('task', number));
    (session.pullRequests || []).forEach(number => add('pullRequest', number));
    (session.branches || []).forEach(branch => add('branch', branch));
    (session.worktrees || []).forEach(({ branch }) => add('branch', branch));
  });
  const references = node.folder.references || [];
  const isKnown = ({ kind, value }) => references.some(reference => (
    (kind === 'folder' ? reference.kind === 'folder' && isSamePath(reference.value, value) : reference.kind === kind && String(reference.value) === value)
  ));
  return [...found.values()]
    .filter(item => !isKnown(item))
    .sort((a, b) => b.count - a.count || SUGGESTION_KINDS.indexOf(a.kind) - SUGGESTION_KINDS.indexOf(b.kind))
    .slice(0, limit);
}
