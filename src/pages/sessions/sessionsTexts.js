import { countOf } from '../work/workTexts';

/** The label of a session: { kind, text } for StatusLabel, or null. Waiting for the user is the most urgent. */
export function sessionStateOf({ isWaiting, isWorking, isOpen }) {
  if (isWaiting) return { kind: 'you', text: 'Waits for you' };
  if (isWorking) return { kind: 'working', text: 'Working' };
  if (isOpen) return { kind: 'open', text: 'Open' };
  return null;
}

/** The dot of a folder in the tree: { kind, text } or null. */
export function folderStateOf({ hasWaiting, hasWorking }) {
  if (hasWaiting) return { kind: 'waiting', text: 'A session here waits for you' };
  if (hasWorking) return { kind: 'working', text: 'A session here is working' };
  return null;
}

// Claude reads a short summary of each session, about 350 tokens with its share of the instructions
const TOKENS_PER_SESSION = 350;

/** "about 81 thousand tokens" */
export function estimateSortTokens(sessionCount) {
  const thousands = Math.round((sessionCount * TOKENS_PER_SESSION) / 1000);
  return thousands < 1 ? 'less than a thousand tokens' : `about ${thousands} thousand tokens`;
}

/*
 * SortState, as the backend sends it in GET /library ("sort") and in "sessions-sort-progress":
 * { isRunning, isCancelling, step: 'rules' | 'structure' | 'placing' | 'retrying' | null, part, parts, toSort, placed,
 *   createdFolders, problem, runId, canUndo, ... }. Missing fields are treated as unknown.
 */
const STEP_TEXTS = {
  rules: 'Claude is sorting: placing sessions by their task numbers',
  structure: 'Claude is sorting: planning the folders',
  retrying: 'Claude is sorting: trying again for the sessions it left out',
};

export function describeSortProgress(sort) {
  if (sort.isCancelling) return 'Claude stops sorting after this part…';
  if (STEP_TEXTS[sort.step]) return STEP_TEXTS[sort.step];
  if (sort.parts) return `Claude is sorting: part ${Math.max(1, sort.part || 1)} of ${sort.parts}`;
  return 'Claude is sorting…';
}

export function describeSortResult(sort) {
  const placed = sort.placed || 0;
  const folders = sort.createdFolders || 0;
  const parts = [placed ? `Claude placed ${countOf(placed, 'session')}` : 'Claude placed no session'];
  if (folders) parts.push(`made ${countOf(folders, 'new folder')}`);
  const problem = sort.problem ? ` ${sort.problem.replace(/[.\s]*$/, '.')}` : '';
  return `${parts.join(' and ')}.${problem}`;
}

export const describeMove = (count, target) => `Moved ${countOf(count, 'session')} to ${target}`;

/** "25 Dec 2026" */
export function describeDay(isoTime) {
  const date = new Date(isoTime);
  return Number.isNaN(date.getTime()) ? 'an unknown day' : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export const DONE_TEXTS = {
  markButton: 'Mark as done',
  markTitle: 'Its work is finished. The folder moves to “Done” at the bottom of the folders and keeps its place for a reopen. Its sessions stay in the search.',
  groupTitle: 'Folders you marked as done. Drag a folder here to mark it as done.',
  viewIntro: 'Folders you marked as done, the newest first. Each keeps its place, so “Reopen” puts it back there. Their sessions stay in the search. Claude puts a new session into a done folder only when it clearly continues that work.',
  empty: 'No folder is marked as done yet. Use “Mark as done” on a folder, or drag a folder onto “Done” at the bottom of the folders.',
};

/** The first line of a description, for one row. */
export const firstLineOf = text => (text || '').split('\n').find(line => line.trim())?.trim() || '';

export const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

/** The extra shortcuts of this page, for the list behind "?". */
export const PAGE_SHORTCUTS = [{
  title: 'On the Sessions page',
  shortcuts: [
    { keys: '/', text: 'Search sessions, folders and task numbers. Escape clears the search, Enter goes to the first hit' },
    { keys: 'H L', text: 'In the folders on the left: fold, unfold a folder' },
    { keys: 'F2', text: 'Rename the folder that has the focus' },
    { keys: 'Ctrl+Z', text: 'Undo the last change. Works outside a text field' },
    { keys: 'Ctrl+click', text: 'Select one more session. Shift+click selects all sessions in between' },
  ],
}];
