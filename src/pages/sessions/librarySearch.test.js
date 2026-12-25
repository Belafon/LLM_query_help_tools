import { buildTree } from './libraryModel';
import { searchLibrary, splitByWords, toWords } from './librarySearch';
import { FOLDERS, SESSIONS } from './testLibrary';

const tree = buildTree(FOLDERS, SESSIONS);
const ids = list => list.map(({ id }) => id);

test('an empty search is no search', () => {
  expect(searchLibrary(tree, '   ')).toBeNull();
});

test('a task number finds the folder with that reference and the sessions about it', () => {
  const search = searchLibrary(tree, '4351');
  expect(ids(search.folderHits)).toEqual(['f_4351']);
  expect(ids(search.sessionHits)).toEqual(['s1']);
  // The tree shows the hits and the folders above them
  expect([...search.shownIds].sort()).toEqual(['f_4351', 'f_ident', 'f_perm', 'f_rest']);
  expect(search.hitIds.has('f_perm')).toBe(false);
});

test('a hit in a done folder shows under "Done" only, from the done folder down', () => {
  const done = buildTree(FOLDERS.map(each => (each.id === 'f_perm' ? { ...each, doneAt: '2026-12-20T10:00:00Z' } : each)), SESSIONS);
  const search = searchLibrary(done, '4351');
  expect(ids(search.folderHits)).toEqual(['f_4351']);
  expect([...search.shownIds].sort()).toEqual(['f_4351', 'f_perm']);
});

test('every word must be found in the same folder or session, in any order and case', () => {
  expect(ids(searchLibrary(tree, 'LISTS job').sessionHits)).toEqual(['s1']);
  expect(ids(searchLibrary(tree, 'job tomato').sessionHits)).toEqual([]);
  expect(ids(searchLibrary(tree, 'pr 2960').folderHits)).toEqual(['f_4351']);
  expect(ids(searchLibrary(tree, '#4351').sessionHits)).toEqual(['s1']);
});

test('finds descriptions, branches and paths of Linux and Windows', () => {
  expect(ids(searchLibrary(tree, 'who may').folderHits)).toEqual(['f_perm']);
  expect(ids(searchLibrary(tree, 'fix/job').sessionHits)).toEqual(['s2']);
  expect(ids(searchLibrary(tree, '/home/me/src').sessionHits)).toEqual(['s5']);
  expect(ids(searchLibrary(tree, 'sources\\restapi3').sessionHits)).toHaveLength(6);
});

test('a hit in a session of no folder shows no folder in the tree', () => {
  const search = searchLibrary(tree, 'ping');
  expect(ids(search.sessionHits)).toEqual(['s6']);
  expect(search.shownIds.size).toBe(0);
});

test('marks the words of the search, also with characters that mean something in a pattern', () => {
  expect(splitByWords('Fix the C++ build of fix', toWords('fix c++'))).toEqual([
    { text: 'Fix', isHit: true },
    { text: ' the ', isHit: false },
    { text: 'C++', isHit: true },
    { text: ' build of ', isHit: false },
    { text: 'fix', isHit: true },
  ]);
  expect(splitByWords('plain', [])).toEqual([{ text: 'plain', isHit: false }]);
});
