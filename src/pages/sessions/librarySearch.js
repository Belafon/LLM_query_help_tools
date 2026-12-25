import { flattenTree, newestFirst, pathOf } from './libraryModel';

/** The words of a search. Every word must be found in the same folder or session, in any order. */
export const toWords = query => (query || '').toLowerCase().split(/\s+/).filter(Boolean);

const matchesAll = (text, words) => words.every(word => text.includes(word));

export function textOfFolder(folder) {
  const references = (folder.references || []).flatMap(({ kind, value, label, repo }) => [
    value, label, repo, kind === 'task' ? `#${value}` : null, kind === 'pullRequest' ? `pr ${value} !${value}` : null,
  ]);
  return [folder.name, folder.description, ...references].filter(Boolean).join('\n').toLowerCase();
}

export function textOfSession(session) {
  const { title, about, cwd, tasks = [], pullRequests = [], branches = [], worktrees = [] } = session;
  return [
    title, about, cwd, session.id,
    ...tasks.map(number => `#${number}`),
    ...pullRequests.map(number => `pr ${number} !${number}`),
    ...branches,
    ...worktrees.flatMap(({ folder, branch }) => [folder, branch]),
  ].filter(Boolean).join('\n').toLowerCase();
}

/**
 * Searches the whole library in the browser. Returns { words, folderHits: [node], sessionHits: [session],
 * shownIds: Set }. "shownIds" are the folders that the tree shows: the hits and the folders above them.
 * Sessions are found by their own texts, not by the folder they are in, so a search for a project does not list
 * all of its sessions.
 */
export function searchLibrary(tree, query) {
  const words = toWords(query);
  if (!words.length) return null;
  const folderHits = flattenTree(tree.roots).filter(node => matchesAll(textOfFolder(node.folder), words));
  const sessionHits = [...tree.sessionsById.values()].filter(session => matchesAll(textOfSession(session), words)).sort(newestFirst);
  const shownIds = new Set();
  // A hit in a done folder shows under "Done", from the done folder down, not under the current folders above it
  const show = id => {
    const path = pathOf(tree.byId, id);
    const isInDone = path[path.length - 1]?.isInDone;
    path.filter(node => !isInDone || node.isInDone).forEach(node => shownIds.add(node.id));
  };
  folderHits.forEach(node => show(node.id));
  sessionHits.forEach(session => {
    if (tree.byId.has(session.folderId)) show(session.folderId);
  });
  return { words, folderHits, sessionHits, shownIds, hitIds: new Set(folderHits.map(node => node.id)) };
}

const escapeForPattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits a text into the parts that a search found and the rest: [{ text, isHit }]. */
export function splitByWords(text, words) {
  if (!text || !words?.length) return [{ text: text || '', isHit: false }];
  const pattern = new RegExp(`(${words.map(escapeForPattern).join('|')})`, 'gi');
  return text.split(pattern).filter(Boolean).map(part => ({ text: part, isHit: words.includes(part.toLowerCase()) }));
}
