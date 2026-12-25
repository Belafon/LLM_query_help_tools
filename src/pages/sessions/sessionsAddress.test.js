import { readAddress, sessionsPath, UNSORTED } from './sessionsAddress';

const read = (folderId, search) => readAddress(folderId, new URLSearchParams(search));

test('builds the addresses of the page', () => {
  expect(sessionsPath(null)).toBe('/sessions');
  expect(sessionsPath('f_a b')).toBe('/sessions/f/f_a%20b');
  expect(sessionsPath(UNSORTED, { session: 'abc' })).toBe('/sessions/f/unsorted?session=abc');
  expect(sessionsPath('f_1', { session: 'new', in: 'f_2' })).toBe('/sessions/f/f_1?session=new&in=f_2');
  // "in" belongs only to the form for a new session
  expect(sessionsPath('f_1', { session: 'abc', in: 'f_2' })).toBe('/sessions/f/f_1?session=abc');
});

test('reads the folder and the chat', () => {
  expect(read(undefined, '')).toEqual({ folderId: null, chat: null, chatParams: {} });
  expect(read('f_1', '?session=abc')).toEqual({ folderId: 'f_1', chat: { kind: 'session', id: 'abc' }, chatParams: { session: 'abc' } });
});

test('the form for a new session keeps its folder while the user looks at other folders', () => {
  expect(read('f_1', '?session=new')).toEqual({ folderId: 'f_1', chat: { kind: 'new', folderId: 'f_1' }, chatParams: { session: 'new', in: 'f_1' } });
  expect(read('f_9', '?session=new&in=f_1').chat).toEqual({ kind: 'new', folderId: 'f_1' });
  expect(read(UNSORTED, '?session=new').chat).toEqual({ kind: 'new', folderId: null });
  expect(read(undefined, '?session=new').chatParams).toEqual({ session: 'new' });
});
