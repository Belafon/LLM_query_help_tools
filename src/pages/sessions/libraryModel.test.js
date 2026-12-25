import {
  buildTree, childrenOf, currentRoots, describePath, doneChildrenOf, doneNodeOf, findDropProblem, findNameProblem, findWorkFolder, isInSubtree,
  shownChildren, suggestReferences, TOP_LEVEL,
} from './libraryModel';
import { samePath } from './references';
import { DONE, UNSORTED } from './sessionsAddress';
import { folder, FOLDERS, session, SESSIONS } from './testLibrary';

const tree = buildTree(FOLDERS, SESSIONS);
const node = id => tree.byId.get(id);
const names = nodes => nodes.map(each => each.folder.name);

test('counts sessions with their subfolders and shows working and waiting sessions on every folder above', () => {
  expect(node('f_4351').count).toBe(2);
  expect(node('f_perm').count).toBe(3);
  expect(node('f_rest').count).toBe(4);
  expect(node('f_ident').count).toBe(4);
  expect(node('f_ident').hasWorking).toBe(true);
  expect(node('f_ident').hasWaiting).toBe(true);
  expect(node('f_jobs').hasWorking).toBe(false);
  expect(node('f_rest').lastActivityAt).toBe(SESSIONS.find(({ id }) => id === 's4').lastActivityAt);
});

test('a done folder moves out of the current folders and their counts, and everything below it is done too', () => {
  const marked = FOLDERS.map(each => (
    each.id === 'f_perm' ? { ...each, doneAt: '2026-12-20T10:00:00Z' }
      : each.id === 'f_4351' ? { ...each, doneAt: '2026-12-10T10:00:00Z' }
        : each.id === 'f_llm' ? { ...each, doneAt: '2026-12-22T10:00:00Z' } : each
  ));
  const done = buildTree(marked, SESSIONS);
  const at = id => done.byId.get(id);
  // RestApi keeps only Jobs: Permissions and its 4351 are done, with their working and waiting sessions
  expect([at('f_rest').count, at('f_rest').hasWorking, at('f_rest').hasWaiting]).toEqual([1, false, false]);
  expect([at('f_perm').count, at('f_perm').hasWorking]).toEqual([3, true]);
  expect([at('f_4351').isDone, at('f_4351').isInDone, at('f_jobs').isInDone]).toEqual([true, true, false]);
  // 4351 is inside Permissions, so only Permissions and LLM query tools head the group, the newest first
  expect(names(done.doneRoots)).toEqual(['LLM query tools', 'Permissions']);
  expect(names(currentRoots(done))).toEqual(['IdentLock']);
  expect(names(done.roots)).toEqual(['IdentLock', 'LLM query tools']);
  expect(names(shownChildren(at('f_rest')))).toEqual(['Jobs']);
  expect(names(doneChildrenOf(at('f_rest')))).toEqual(['Permissions']);
  // Inside a done folder all subfolders are shown, also those marked on their own
  expect(names(shownChildren(at('f_perm')))).toEqual(['4351 Cross-workspace job permissions']);
  expect(doneChildrenOf(at('f_perm'))).toEqual([]);
  expect(doneNodeOf(done.byId, 'f_4351').id).toBe('f_4351');
  expect(doneNodeOf(done.byId, 'f_jobs')).toBeNull();

  // A folder dropped onto "Done" is marked as done; sessions and done folders cannot go there
  expect(findDropProblem(done, { kind: 'folder', id: 'f_jobs' }, DONE)).toBe('');
  expect(findDropProblem(done, { kind: 'folder', id: 'f_4351' }, DONE)).toBe('This folder is done already.');
  expect(findDropProblem(done, { kind: 'sessions', ids: ['s4'] }, DONE)).toMatch(/Only a folder/);
  // Names must still differ from done folders next to it
  expect(findNameProblem('permissions', childrenOf(done, 'f_rest'))).toBe('A folder with this name is here already.');
});

test('sorts folders by name, naturally and without case, and sessions newest first', () => {
  expect(names(tree.roots)).toEqual(['IdentLock', 'LLM query tools']);
  expect(names(node('f_ident').children)).toEqual(['RestApi', 'task 2', 'Task 10']);
  expect(node('f_4351').sessions.map(({ id }) => id)).toEqual(['s1', 's2']);
});

test('a session without a folder, or of a folder that is gone, is not sorted', () => {
  expect(tree.unsorted.map(({ id }) => id)).toEqual(['s6', 's7']);
});

test('a folder whose parent is missing or makes a loop stands on the top level', () => {
  const looped = buildTree([folder('a', 'A', 'b'), folder('b', 'B', 'a'), folder('c', 'C', 'missing')], []);
  expect(names(looped.roots)).toEqual(['B', 'C']);
  expect(names(looped.byId.get('b').children)).toEqual(['A']);
});

test('describes paths and subtrees', () => {
  expect(describePath(tree.byId, 'f_4351')).toBe('IdentLock › RestApi › Permissions › 4351 Cross-workspace job permissions');
  expect(isInSubtree(tree.byId, 'f_4351', 'f_rest')).toBe(true);
  expect(isInSubtree(tree.byId, 'f_rest', 'f_4351')).toBe(false);
});

describe('drop rules', () => {
  const sessions = ids => ({ kind: 'sessions', ids });
  const folderDrag = id => ({ kind: 'folder', id });

  test('sessions can go to any other folder and to "Not sorted yet"', () => {
    expect(findDropProblem(tree, sessions(['s1']), 'f_jobs')).toBe('');
    expect(findDropProblem(tree, sessions(['s1']), UNSORTED)).toBe('');
    expect(findDropProblem(tree, sessions(['s1', 's2']), 'f_4351')).toMatch(/here already/);
    expect(findDropProblem(tree, sessions(['s1', 's4']), 'f_4351')).toBe('');
    expect(findDropProblem(tree, sessions(['s7']), UNSORTED)).toMatch(/here already/);
    expect(findDropProblem(tree, sessions(['s1']), TOP_LEVEL)).toMatch(/into a folder/);
  });

  test('a folder cannot go into itself, into its own subtree, or where it is', () => {
    expect(findDropProblem(tree, folderDrag('f_rest'), 'f_rest')).toMatch(/itself/);
    expect(findDropProblem(tree, folderDrag('f_rest'), 'f_4351')).toMatch(/own subfolder/);
    expect(findDropProblem(tree, folderDrag('f_rest'), 'f_ident')).toMatch(/here already/);
    expect(findDropProblem(tree, folderDrag('f_rest'), UNSORTED)).toMatch(/Only sessions/);
    expect(findDropProblem(tree, folderDrag('f_jobs'), 'f_llm')).toBe('');
    expect(findDropProblem(tree, folderDrag('f_jobs'), TOP_LEVEL)).toBe('');
    expect(findDropProblem(tree, folderDrag('f_ident'), TOP_LEVEL)).toMatch(/here already/);
  });

  test('a folder cannot meet a folder of the same name, and the tree stays at most 6 levels deep', () => {
    const named = buildTree([...FOLDERS, folder('f_jobs2', 'JOBS', 'f_llm')], []);
    expect(findDropProblem(named, folderDrag('f_jobs'), 'f_llm')).toMatch(/named “Jobs”/);
    const deep = buildTree(['a', 'b', 'c', 'd', 'e'].map((id, index, all) => folder(id, id, index ? all[index - 1] : null)).concat(folder('x', 'X'), folder('y', 'Y', 'x')), []);
    expect(findDropProblem(deep, folderDrag('x'), 'd')).toBe('');
    expect(findDropProblem(deep, folderDrag('x'), 'e')).toMatch(/6 levels/);
  });
});

test('names are checked like the backend does', () => {
  const siblings = node('f_ident').children;
  expect(findNameProblem('  ', siblings)).toBe('Write a name.');
  expect(findNameProblem('x'.repeat(81), siblings)).toMatch(/80 characters/);
  expect(findNameProblem('restapi', siblings)).toMatch(/here already/);
  expect(findNameProblem('RestApi', siblings, 'f_rest')).toBe('');
});

test('the work folder comes from the folder or the nearest parent, otherwise from the newest session', () => {
  expect(findWorkFolder(tree.byId, 'f_4351')).toMatchObject({ path: 'C:\\Sources\\RestApi3', isFromSession: false });
  expect(findWorkFolder(tree.byId, 'f_4351').fromNode.id).toBe('f_rest');
  expect(findWorkFolder(tree.byId, 'f_llm')).toMatchObject({ path: '/home/me/src/llm-tools', isFromSession: true });
  expect(findWorkFolder(tree.byId, 'f_task2')).toBeNull();
});

test('suggests what the sessions worked on and the folder does not have yet', () => {
  const withSessions = buildTree(FOLDERS, [
    ...SESSIONS,
    session('s8', 'f_4351', 8, { cwd: 'c:\\sources\\restapi3\\', tasks: [4351, 4400], pullRequests: [2960, 2970] }),
  ]);
  const suggestions = suggestReferences(withSessions.byId.get('f_4351'), samePath);
  expect(suggestions).toEqual(expect.arrayContaining([
    { kind: 'folder', value: 'C:\\Sources\\RestApi3', count: 3 },
    { kind: 'task', value: '4400', count: 1 },
    { kind: 'pullRequest', value: '2970', count: 1 },
    { kind: 'branch', value: 'fix/job-permissions', count: 1 },
  ]));
  expect(suggestions.some(({ value }) => value === '4351' || value === '2960')).toBe(false);
  expect(suggestions[0].kind).toBe('folder');
});
