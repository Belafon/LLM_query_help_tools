import { splitLibraryContext } from '../work/chat/libraryContext';
import {
  addChip, baseChipsOf, BASE_FOLDER, BASE_SESSIONS, chipFromFolder, chipFromPath, chipFromSession, chipFromText,
  chipsFromDrag, NO_CHOICE, putBackBaseChips, removeChip, removedBaseChips, toContextBody, visibleChips,
} from './contextChips';
import { buildTree } from './libraryModel';
import { FOLDERS, SESSIONS } from './testLibrary';

const tree = buildTree(FOLDERS, SESSIONS);
const labels = chips => chips.map(({ label }) => label);
// The work folder of "RestApi", which the form shows already: it is no chip
const WORK_FOLDER = 'C:\\Sources\\RestApi3';

test('a new session in a folder gets the folder, its sessions and its references', () => {
  const base = baseChipsOf(tree, 'f_4351', WORK_FOLDER);
  expect(labels(base)).toEqual(['This folder', '2 sessions here', 'DevOps 4351', 'PR 2960']);
  expect(base.every(chip => chip.isBase)).toBe(true);
  expect(baseChipsOf(tree, null)).toEqual([]);
});

test('the work folder is no chip: the form shows it as the work folder', () => {
  expect(labels(baseChipsOf(tree, 'f_rest', 'c:/sources/restapi3'))).toEqual(['This folder', '4 sessions here']);
  expect(labels(baseChipsOf(tree, 'f_rest', '/elsewhere'))).toEqual(['This folder', '4 sessions here', 'C:\\Sources\\RestApi3']);
});

test('a new session also gets the references of the folders above, and each chip says what Claude may read', () => {
  const notes = { id: 'r_notes', kind: 'folder', value: '/home/me/notes', addedBy: 'claude' };
  const withNotes = buildTree(FOLDERS.map(each => (each.id === 'f_perm' ? { ...each, references: [notes] } : each)), SESSIONS);
  const base = baseChipsOf(withNotes, 'f_4351', '/elsewhere');
  expect(labels(base)).toEqual(['This folder', '2 sessions here', 'DevOps 4351', 'PR 2960', '/home/me/notes', 'C:\\Sources\\RestApi3']);
  expect(base.find(chip => chip.refId === 'r_notes').title)
    .toBe('/home/me/notes\nfrom “Permissions”\nClaude gets this path as text only. To let Claude read it, confirm it on the folder card.');
  const work = base.find(chip => chip.refId === 'r_work');
  expect(work.title).toBe('C:\\Sources\\RestApi3\nfrom “RestApi”\nClaude may also read this folder.');
  expect(base.find(chip => chip.refId === 'r_task').title).toBe('4351');

  // Leaving out a reference of a folder above tells the backend its id
  expect(toContextBody('f_4351', removeChip(NO_CHOICE, work.key), base).leaveOut)
    .toEqual({ folder: false, sessions: false, referenceIds: ['r_work'] });
});

test('added chips can be removed; nothing is added twice', () => {
  const base = baseChipsOf(tree, 'f_4351', WORK_FOLDER);

  const session = chipFromSession(tree.sessionsById.get('s5'));
  let choice = addChip(NO_CHOICE, session, base);
  choice = addChip(choice, session, base);
  expect(choice.added).toHaveLength(1);
  expect(labels(visibleChips(base, choice))).toEqual(['This folder', '2 sessions here', 'DevOps 4351', 'PR 2960', 'Sessions page plan']);

  // The folder itself, dragged onto the strip, is the base chip "This folder" already, and so is its task
  choice = addChip(choice, chipFromFolder(tree, 'f_4351'), base);
  choice = addChip(choice, chipFromText('4351'), base);
  expect(choice.added).toHaveLength(1);
  expect(base.find(chip => chip.key === BASE_FOLDER).value).toBe('f_4351');

  choice = removeChip(choice, session.key);
  expect(choice.added).toEqual([]);
});

test('the body for the backend names the folder and what the user added', () => {
  expect(toContextBody('f_4351', NO_CHOICE)).toEqual({ folderId: 'f_4351', references: [] });
  expect(toContextBody(null)).toEqual({ folderId: null, references: [] });

  const base = baseChipsOf(tree, 'f_4351', WORK_FOLDER);
  let choice = addChip(NO_CHOICE, chipFromSession(tree.sessionsById.get('s5')), base);
  choice = addChip(choice, chipFromPath('/home/me/notes.md', false), base);
  expect(toContextBody('f_4351', choice)).toEqual({
    folderId: 'f_4351',
    references: [{ kind: 'session', value: 's5' }, { kind: 'file', value: '/home/me/notes.md' }],
  });
});

test('base chips can be left out and put back, and the backend is told what to leave out', () => {
  const base = baseChipsOf(tree, 'f_4351', WORK_FOLDER);
  const task = base.find(chip => chip.label === 'DevOps 4351');
  let choice = removeChip(NO_CHOICE, BASE_SESSIONS);
  choice = removeChip(choice, task.key);
  expect(labels(visibleChips(base, choice))).toEqual(['This folder', 'PR 2960']);
  expect(removedBaseChips(base, choice).map(chip => chip.label)).toEqual(['2 sessions here', 'DevOps 4351']);
  expect(toContextBody('f_4351', choice, base)).toEqual({
    folderId: 'f_4351',
    references: [],
    leaveOut: { folder: false, sessions: true, referenceIds: [task.refId] },
  });

  // Adding the same task again puts the base chip back instead of adding a copy
  choice = addChip(choice, chipFromText('4351'), base);
  expect(choice.added).toEqual([]);
  expect(labels(visibleChips(base, choice))).toEqual(['This folder', 'DevOps 4351', 'PR 2960']);

  expect(visibleChips(base, putBackBaseChips(choice))).toEqual(base);
  expect(toContextBody('f_4351', putBackBaseChips(choice), base)).toEqual({ folderId: 'f_4351', references: [] });
});

test('typed and dragged things become chips', () => {
  expect(chipFromText('#4351')).toMatchObject({ kind: 'task', value: '4351', label: 'DevOps 4351' });
  expect(chipFromText('C:\\Sources\\RestApi3')).toMatchObject({ kind: 'folder', label: 'C:\\Sources\\RestApi3' });
  expect(chipFromText('/home/me/src/app/README.md')).toMatchObject({ kind: 'file', label: '/home/…/README.md' });
  expect(chipFromText('feature/x')).toMatchObject({ kind: 'branch', value: 'feature/x' });
  expect(chipFromText('')).toBeNull();
  expect(labels(chipsFromDrag(tree, { kind: 'sessions', ids: ['s1', 'gone', 's5'] }))).toEqual(['Issue 4351 cross-workspace', 'Sessions page plan']);
  expect(labels(chipsFromDrag(tree, { kind: 'folder', id: 'f_llm' }))).toEqual(['LLM query tools']);
});

test('the chat folds the context block that Claude got, and keeps what the user wrote', () => {
  const prompt = '<session-library-context>\nYou work in the folder "IdentLock".\n</session-library-context>\n\nFix the job list.';
  expect(splitLibraryContext(prompt)).toEqual({ context: 'You work in the folder "IdentLock".', text: 'Fix the job list.' });
  expect(splitLibraryContext('  Just a prompt  ')).toEqual({ context: '', text: '  Just a prompt  ' });
});
