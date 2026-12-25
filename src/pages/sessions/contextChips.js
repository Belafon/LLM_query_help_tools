import { describePath, pathOf } from './libraryModel';
import { chipTextOf, guessReference, lastPartOf, samePath } from './references';
import { countOf } from '../work/workTexts';

/*
 * The chips "Claude gets" above a prompt. A chip is { key, kind, value, label, title, isBase, refId }.
 * Base chips come from the folder of a new session: the folder itself, its sessions, its references and those of
 * the folders above it. The backend gives them for "folderId" unless "leaveOut" names them. Added chips are what the user added: sessions, folders of
 * the library, paths, tasks, PRs, branches and links. They go to the backend as "references".
 * What the user chose is { added: [chip], left: [keys of base chips that the user removed] }.
 */
export const BASE_FOLDER = 'base:folder';
export const BASE_SESSIONS = 'base:sessions';
export const NO_CHOICE = { added: [], left: [] };
// The backend tells Claude at most this many sessions of the folder
export const SESSIONS_TOLD = 20;

const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

function describeSessionsHere(count) {
  if (count > SESSIONS_TOLD) return `${SESSIONS_TOLD} newest of ${count} sessions here`;
  return `${countOf(count, 'session')} here`;
}

// Claude may read a folder that the user added; one that Claude added is only named, the runner would refuse it
export const READS_FOLDER = 'Claude may also read this folder.';
export const TEXT_ONLY = 'Claude gets this path as text only. To let Claude read it, confirm it on the folder card.';

function referenceTitle(reference, owner, folderId) {
  const lines = [reference.value];
  if (owner.id !== folderId) lines.push(`from “${owner.folder.name}”`);
  if (reference.kind === 'folder') lines.push(reference.addedBy === 'user' ? READS_FOLDER : TEXT_ONLY);
  return lines.join('\n');
}

/**
 * "cwd" is the work folder of the new session: its reference is not a chip, the form shows it already.
 * The references of the folder come first, then those of the folders above it, the nearest first.
 */
export function baseChipsOf(tree, folderId, cwd = '') {
  const node = folderId && tree.byId.get(folderId);
  if (!node) return [];
  const { folder } = node;
  const chips = [{
    key: BASE_FOLDER,
    kind: 'libraryFolder',
    value: node.id,
    label: 'This folder',
    title: `${describePath(tree.byId, node.id)}${folder.description ? `\n${folder.description}` : ''}\nClaude gets its name, its description and the descriptions of the folders above it.`,
    isBase: true,
  }];
  if (node.count) {
    chips.push({
      key: BASE_SESSIONS,
      kind: 'sessions',
      value: node.id,
      label: describeSessionsHere(node.count),
      title: 'Claude gets the title, the about line and the id of each session, and a command to read them.',
      isBase: true,
    });
  }
  pathOf(tree.byId, node.id).reverse().forEach(owner => {
    (owner.folder.references || []).forEach(reference => {
      if (reference.kind === 'folder' && cwd && samePath(reference.value, cwd)) return;
      chips.push({
        key: `base:ref:${reference.id}`,
        kind: reference.kind,
        value: reference.value,
        label: chipTextOf(reference),
        title: referenceTitle(reference, owner, node.id),
        isBase: true,
        refId: reference.id,
      });
    });
  });
  return chips;
}

const isSameThing = (a, b) => a.kind === b.kind && (
  a.kind === 'folder' || a.kind === 'file' ? samePath(a.value, b.value) : String(a.value) === String(b.value)
);

const addedOf = choice => choice?.added || [];
const leftOf = choice => choice?.left || [];
const isBaseKey = key => key.startsWith('base:');

export const visibleChips = (base, choice = NO_CHOICE) => [...base.filter(chip => !leftOf(choice).includes(chip.key)), ...addedOf(choice)];

/** The base chips that the user removed, for "Put back". */
export const removedBaseChips = (base, choice = NO_CHOICE) => base.filter(chip => leftOf(choice).includes(chip.key));

/** A chip that is there already, also as a base chip, is not added twice. Adding a removed base chip puts it back. */
export function addChip(choice, chip, base = []) {
  if (!chip) return choice;
  const sameBase = base.find(other => isSameThing(other, chip));
  if (sameBase) return { ...choice, left: leftOf(choice).filter(key => key !== sameBase.key) };
  const added = addedOf(choice);
  if (added.some(other => isSameThing(other, chip))) return choice;
  return { ...choice, added: [...added, chip] };
}

/** An added chip goes away; a base chip is only left out, so that "Put back" can bring it again. */
export const removeChip = (choice, key) => (isBaseKey(key)
  ? { ...choice, left: [...new Set([...leftOf(choice), key])] }
  : { ...choice, added: addedOf(choice).filter(chip => chip.key !== key) });

export const putBackBaseChips = choice => ({ ...choice, left: [] });

/** The body for POST /context and the context part of POST /start. "base" are the base chips of the folder. */
export function toContextBody(folderId, choice = NO_CHOICE, base = []) {
  const body = { folderId: folderId || null, references: addedOf(choice).map(({ kind, value }) => ({ kind, value })) };
  const left = removedBaseChips(base, choice).map(({ key }) => key);
  if (!left.length) return body;
  return {
    ...body,
    leaveOut: {
      folder: left.includes(BASE_FOLDER),
      sessions: left.includes(BASE_SESSIONS),
      referenceIds: base.filter(chip => chip.refId && left.includes(chip.key)).map(({ refId }) => refId),
    },
  };
}

export const chipFromSession = session => ({
  key: `session:${session.id}`,
  kind: 'session',
  value: session.id,
  label: shorten(session.title || 'Session without a title', 40),
  title: [session.title, session.about, 'Claude gets its title and a command to read it.'].filter(Boolean).join('\n'),
});

export function chipFromFolder(tree, id) {
  const node = tree.byId.get(id);
  if (!node) return null;
  return {
    key: `libraryFolder:${id}`,
    kind: 'libraryFolder',
    value: id,
    label: node.folder.name,
    title: `${describePath(tree.byId, id)}\nClaude gets its description and the list of its sessions.`,
  };
}

export const chipFromPath = (path, isFolder) => ({
  key: `${isFolder ? 'folder' : 'file'}:${path}`,
  kind: isFolder ? 'folder' : 'file',
  value: path,
  label: chipTextOf({ kind: 'folder', value: path }),
  title: path,
});

const looksLikeFile = path => /\.[a-z0-9]{1,8}$/i.test(lastPartOf(path));

/** A typed text: a task number, a PR, a link, a path or a branch name. Null for an empty text. */
export function chipFromText(text) {
  const guess = guessReference(text);
  if (!guess) return null;
  if (guess.kind === 'path') return chipFromPath(guess.value, !looksLikeFile(guess.value));
  return { key: `${guess.kind}:${guess.value}`, kind: guess.kind, value: guess.value, label: chipTextOf(guess), title: guess.value };
}

/** The chips for what is dragged onto a strip. */
export function chipsFromDrag(tree, drag) {
  if (drag?.kind === 'sessions') return drag.ids.map(id => tree.sessionsById.get(id)).filter(Boolean).map(chipFromSession);
  if (drag?.kind === 'folder') return [chipFromFolder(tree, drag.id)].filter(Boolean);
  return [];
}

export const addChips = (choice, chips, base) => chips.reduce((next, chip) => addChip(next, chip, base), choice);
