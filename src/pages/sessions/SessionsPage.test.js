import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { listenToWorkMessages } from '../work/workMessages';
import SessionsPage from './SessionsPage';
import { FOLDERS, SESSIONS } from './testLibrary';

// Jest of this app cannot load react-router 7, so a small router stands in: one address, links and navigate
jest.mock('react-router-dom', () => {
  const React = require('react');
  let address = new URL('http://localhost/sessions');
  const listeners = new Set();
  const subscribe = listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const navigate = to => {
    address = new URL(to, address);
    listeners.forEach(listener => listener());
  };
  const useHref = () => React.useSyncExternalStore(subscribe, () => address.href);
  const Link = ({ to, onClick, replace, children, ...props }) => (
    <a
      href={to}
      {...props}
      onClick={event => {
        onClick?.(event);
        if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.metaKey) return;
        event.preventDefault();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
  return {
    Link,
    NavLink: Link,
    createSearchParams: init => new URLSearchParams(init),
    useNavigate: () => navigate,
    useParams: () => {
      const match = new URL(useHref()).pathname.match(/^\/sessions\/f\/([^/]+)/);
      return match ? { folderId: decodeURIComponent(match[1]) } : {};
    },
    useSearchParams: () => {
      const href = useHref();
      return [React.useMemo(() => new URL(href).searchParams, [href])];
    },
    useLocation: () => {
      const url = new URL(useHref());
      return { pathname: url.pathname, search: url.search };
    },
    mockGoTo: navigate,
    mockAddress: () => `${address.pathname}${address.search}`,
  };
}, { virtual: true });
jest.mock('../work/workMessages', () => ({ listenToWorkMessages: jest.fn(() => () => {}) }));
jest.mock('../work/chat/ChatMarkdown', () => () => null);
// The chat talks to the program that runs Claude; here it only shows which session it would open, and counts its starts
const mockChatStarts = { count: 0 };
jest.mock('../work/chat/SessionChat', () => {
  const { useEffect } = require('react');
  return ({ session }) => {
    useEffect(() => { mockChatStarts.count += 1; }, []);
    return <p>Chat of {session.id} in {session.cwd}</p>;
  };
});

const router = jest.requireMock('react-router-dom');
const API = 'http://localhost:3456/api/sessions';

let library;
let requests;
let answers;

function answer(status, body) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

/** An answer of the backend that refuses, for "answers". */
const refusal = (status, error) => ({ mockStatus: status, body: { error } });

// jsdom knows no layout: every element counts as visible for the keyboard navigation of the shortcuts
beforeAll(() => {
  if (!Element.prototype.checkVisibility) Element.prototype.checkVisibility = () => true;
  // This jsdom has no modal dialogs
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open'); };
  }
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  library = { folders: FOLDERS, sessions: SESSIONS, unsortedCount: 2, sort: null, devops: null };
  requests = [];
  answers = {};
  global.fetch = jest.fn((url, options = {}) => {
    const method = options.method || 'GET';
    const path = String(url).replace(/^https?:\/\/[^/]+\/api\/sessions/, '');
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ method, path, body });
    if (method === 'GET' && path === '/library') return answer(200, library);
    const key = `${method} ${path}`;
    const value = typeof answers[key] === 'function' ? answers[key](body) : answers[key] || {};
    return value.mockStatus ? answer(value.mockStatus, value.body) : answer(200, value);
  });
  listenToWorkMessages.mockClear();
  mockChatStarts.count = 0;
});

const tree = () => within(screen.getByRole('navigation', { name: 'Folders' }));
const toastOf = text => screen.getByText(text).closest('.lib-toast');
const countOfNode = name => tree().getByRole('link', { name }).closest('[data-item]').querySelector('.lib-count').textContent;
const changes = () => requests.filter(({ method }) => method !== 'GET');

// The page keeps the last answer for the next visit, so it waits here for the answer of this test
async function showPage(path) {
  act(() => router.mockGoTo(path));
  render(<SessionsPage />);
  await waitFor(() => expect(requests.some(({ path: asked }) => asked === '/library')).toBe(true));
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  await screen.findByRole('navigation', { name: 'Folders' });
}

test('shows the folders with their counts, opens a folder, unfolds the tree and searches everywhere', async () => {
  await showPage('/sessions');
  expect(global.fetch.mock.calls[0][0]).toBe(`${API}/library`);

  // Folders only in the tree; a count includes the subfolders
  expect(countOfNode('Not sorted yet')).toBe('2');
  expect(countOfNode('IdentLock')).toBe('4');
  expect(countOfNode('LLM query tools')).toBe('1');
  expect(tree().queryByRole('link', { name: 'RestApi' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'All sessions' })).toBeInTheDocument();
  expect(screen.getByText(/7 sessions in 8 folders/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Sort new sessions (2)' })).toBeInTheDocument();

  fireEvent.click(tree().getByRole('link', { name: 'IdentLock' }));
  expect(router.mockAddress()).toBe('/sessions/f/f_ident');
  expect(await screen.findByRole('heading', { level: 1, name: 'IdentLock' })).toBeInTheDocument();
  const subfolders = screen.getByRole('heading', { name: 'Folders (3)' }).closest('section');
  expect(within(subfolders).getAllByRole('link').map(link => link.textContent)).toEqual(['RestApi', 'task 2', 'Task 10']);

  fireEvent.click(tree().getByRole('button', { name: 'Unfold IdentLock' }));
  expect(tree().getByRole('link', { name: 'RestApi' })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem('sessions.openFolders'))).toEqual(['f_ident']);

  // A deep folder unfolds the folders above it and shows where it is
  act(() => router.mockGoTo('/sessions/f/f_4351'));
  const crumbs = within(await screen.findByRole('navigation', { name: 'Where this folder is' }));
  expect(crumbs.getAllByRole('listitem').map(item => item.textContent))
    .toEqual(['All folders', 'IdentLock', 'RestApi', 'Permissions', '4351 Cross-workspace job permissions']);
  expect(tree().getByRole('link', { name: '4351 Cross-workspace job permissions' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Issue 4351 cross-workspace' })).toBeInTheDocument();
  expect(screen.getByText('Working')).toBeInTheDocument();

  fireEvent.change(screen.getByRole('searchbox', { name: /Search sessions/ }), { target: { value: 'permissions' } });
  expect(screen.getByRole('heading', { name: 'Search: “permissions”' })).toBeInTheDocument();
  expect(tree().getByRole('heading', { name: 'Folders with hits' })).toBeInTheDocument();
  expect(tree().queryByRole('link', { name: 'LLM query tools' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('searchbox', { name: /Search sessions/ }), { key: 'Escape' });
  expect(screen.queryByRole('heading', { name: /Search:/ })).toBeNull();
});

test('a rename shows a notice with Undo, and Ctrl+Z undoes the change after that', async () => {
  answers['PATCH /folders/f_llm'] = () => {
    library = { ...library, folders: library.folders.map(folder => (folder.id === 'f_llm' ? { ...folder, name: 'Cockpit' } : folder)) };
    return { undo: 'undo-1' };
  };
  await showPage('/sessions/f/f_llm');

  fireEvent.click(screen.getByRole('button', { name: 'Rename LLM query tools' }));
  const field = screen.getByRole('textbox', { name: /New name of the folder LLM query tools/ });
  fireEvent.change(field, { target: { value: 'Cockpit' } });
  fireEvent.submit(field.closest('form'));

  expect(await screen.findByText('Renamed “LLM query tools” to “Cockpit”')).toBeInTheDocument();
  expect(changes()).toEqual([{ method: 'PATCH', path: '/folders/f_llm', body: { name: 'Cockpit' } }]);
  expect(screen.getByRole('heading', { level: 1, name: 'Cockpit' })).toBeInTheDocument();

  fireEvent.click(within(screen.getByText('Renamed “LLM query tools” to “Cockpit”').closest('.lib-toast')).getByRole('button', { name: 'Undo' }));
  expect(await screen.findByText('Undone: Renamed “LLM query tools” to “Cockpit”')).toBeInTheDocument();
  expect(changes().at(-1)).toEqual({ method: 'POST', path: '/undo', body: { undo: 'undo-1' } });

  // Nothing is left to undo
  act(() => document.body.focus());
  fireEvent.keyDown(window, { key: 'z', code: 'KeyZ', ctrlKey: true });
  expect(await screen.findByText('There is nothing to undo.')).toBeInTheDocument();
});

test('a folder marked as done moves to "Done" at the bottom of the tree, and can be reopened or dragged there', async () => {
  const setDone = (id, doneAt) => {
    library = { ...library, folders: library.folders.map(each => (each.id === id ? { ...each, doneAt } : each)) };
  };
  answers['PATCH /folders/f_jobs'] = body => {
    setDone('f_jobs', body.done ? '2026-12-25T09:00:00Z' : null);
    return { undo: body.done ? 'undo-done' : 'undo-reopen' };
  };
  answers['PATCH /folders/f_llm'] = body => {
    setDone('f_llm', body.done ? '2026-12-25T10:00:00Z' : null);
    return { undo: 'undo-drag' };
  };
  await showPage('/sessions/f/f_jobs');
  const doneHead = () => tree().getByRole('link', { name: '✓ Done' }).closest('[data-item]');
  expect(doneHead().querySelector('.lib-count').textContent).toBe('0');

  fireEvent.click(screen.getByRole('button', { name: '✓ Mark as done' }));
  expect(await screen.findByText('Marked “Jobs” as done. It is now under “Done” at the bottom of the folders.')).toBeInTheDocument();
  expect(changes()).toEqual([{ method: 'PATCH', path: '/folders/f_jobs', body: { done: true } }]);
  // The card says since when; the tree shows it under "Done" with the path where it stays, and RestApi counts less
  expect(screen.getByRole('note')).toHaveTextContent('Done since 25 Dec 2026.');
  expect(screen.queryByRole('button', { name: '✓ Mark as done' })).not.toBeInTheDocument();
  expect(doneHead().querySelector('.lib-count').textContent).toBe('1');
  const doneGroup = within(tree().getByRole('list', { name: 'Done folders' }));
  expect(doneGroup.getByRole('link', { name: 'Jobs' }).closest('[data-item]')).toHaveTextContent('in IdentLock › RestApi');
  expect(countOfNode('RestApi')).toBe('3');

  fireEvent.click(within(screen.getByRole('note')).getByRole('button', { name: 'Reopen' }));
  expect(await screen.findByText('Reopened “Jobs”. It is back among the current folders.')).toBeInTheDocument();
  expect(changes().at(-1)).toEqual({ method: 'PATCH', path: '/folders/f_jobs', body: { done: false } });
  expect(screen.queryByRole('note')).not.toBeInTheDocument();
  expect(countOfNode('RestApi')).toBe('4');

  // A folder dragged onto "Done" is marked as done; sessions are not taken
  const dataTransfer = { setData: jest.fn(), setDragImage: jest.fn(), effectAllowed: '', dropEffect: '' };
  const llm = tree().getByRole('link', { name: 'LLM query tools' }).closest('[data-item]');
  fireEvent.dragStart(llm, { dataTransfer });
  fireEvent.dragEnter(doneHead(), { dataTransfer });
  expect(doneHead()).toHaveClass('lib-drop');
  fireEvent.drop(doneHead(), { dataTransfer });
  fireEvent.dragEnd(llm, { dataTransfer });
  expect(await screen.findByText('Marked “LLM query tools” as done. It is now under “Done” at the bottom of the folders.')).toBeInTheDocument();
  expect(changes().at(-1)).toEqual({ method: 'PATCH', path: '/folders/f_llm', body: { done: true } });

  // The list of done folders, the newest first, with the day each was marked
  fireEvent.click(tree().getByRole('link', { name: '✓ Done' }));
  expect(await screen.findByRole('heading', { level: 1, name: '✓ Done' })).toBeInTheDocument();
  const middle = within(document.querySelector('[data-part="folder"]'));
  expect(middle.getByRole('link', { name: 'LLM query tools' }).closest('[data-item]')).toHaveTextContent('done 25 Dec 2026');
});

test('a session dragged onto a folder of the tree moves there; a folder cannot go into its own subfolder', async () => {
  answers['POST /move'] = { undo: 'undo-move' };
  localStorage.setItem('sessions.openFolders', JSON.stringify(['f_ident']));
  await showPage('/sessions/f/unsorted');

  const dataTransfer = { setData: jest.fn(), setDragImage: jest.fn(), effectAllowed: '', dropEffect: '' };
  const row = screen.getByRole('link', { name: 'A ping' }).closest('[data-item]');
  const target = tree().getByRole('link', { name: 'LLM query tools' }).closest('[data-item]');
  fireEvent.dragStart(row, { dataTransfer });
  fireEvent.dragEnter(target, { dataTransfer });
  expect(target).toHaveClass('lib-drop');
  fireEvent.drop(target, { dataTransfer });

  expect(await screen.findByText('Moved 1 session to “LLM query tools”')).toBeInTheDocument();
  expect(changes()).toEqual([{ method: 'POST', path: '/move', body: { sessionIds: ['s6'], folderId: 'f_llm' } }]);
  expect(screen.getByRole('button', { name: 'Open it' })).toBeInTheDocument();

  // IdentLock cannot be dropped into RestApi, its own subfolder: the drop place does not take it
  const folder = tree().getByRole('link', { name: 'IdentLock' }).closest('[data-item]');
  const subfolder = tree().getByRole('link', { name: 'RestApi' }).closest('[data-item]');
  fireEvent.dragStart(folder, { dataTransfer });
  expect(fireEvent.dragOver(subfolder, { dataTransfer })).toBe(true);
  fireEvent.drop(subfolder, { dataTransfer });
  fireEvent.dragEnd(folder, { dataTransfer });
  expect(changes()).toHaveLength(1);
});

test('the progress of sorting comes from the backend, and its end tells what Claude did', async () => {
  await showPage('/sessions');
  const [[workspace, onMessage]] = listenToWorkMessages.mock.calls;
  expect(workspace).toBeUndefined();

  act(() => onMessage({ type: 'sessions-sort-progress', isRunning: true, step: 'placing', part: 2, parts: 3, placed: 1 }));
  expect(screen.getByText('Claude is sorting: part 2 of 3')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Stop sorting' })).toBeInTheDocument();

  act(() => onMessage({ type: 'sessions-sort-progress', isRunning: false, placed: 5, createdFolders: 2, runId: 'r1', canUndo: true }));
  expect(screen.getByText('Claude placed 5 sessions and made 2 new folders.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Show them' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  await waitFor(() => expect(requests.filter(({ path }) => path === '/library').length).toBeGreaterThan(1));
});

test('a new session starts in the folder with what Claude gets, and its chat opens', async () => {
  Object.defineProperty(window, 'crypto', { value: { randomUUID: () => 'client-1' }, configurable: true });
  const cwd = 'C:\\Sources\\RestApi3';
  answers['POST /context'] = { text: '<session-library-context>…</session-library-context>', cwd, cwdSource: 'workFolder', cwdSourceText: 'The work folder of "RestApi", a parent folder.', additionalDirectories: [] };
  answers['POST /start'] = { sessionId: 'new-1', cwd, title: 'Fix the job list' };
  await showPage('/sessions/f/f_4351');

  fireEvent.click(screen.getByRole('button', { name: 'New session here' }));
  expect(router.mockAddress()).toBe('/sessions/f/f_4351?session=new&in=f_4351');
  const form = within(await screen.findByRole('region', { name: 'New Claude session' }));
  const strip = within(form.getByRole('group', { name: 'Claude gets' }));
  expect(strip.getAllByRole('listitem').map(item => item.querySelector('.lib-chip-text')?.textContent).filter(Boolean))
    .toEqual(['This folder', '2 sessions here', 'DevOps 4351', 'PR 2960']);
  // The folder's own chips can be left out and put back
  fireEvent.click(strip.getByRole('button', { name: 'Remove “2 sessions here”' }));
  await waitFor(() => expect(requests.filter(({ path }) => path === '/context').at(-1).body)
    .toEqual({ folderId: 'f_4351', references: [], leaveOut: { folder: false, sessions: true, referenceIds: [] } }));
  fireEvent.click(strip.getByRole('button', { name: 'Put back what this folder gives (1)' }));
  expect(strip.getByText('2 sessions here')).toBeInTheDocument();
  await waitFor(() => expect(form.getByText('The work folder of "RestApi", a parent folder.')).toBeInTheDocument());
  expect(form.getByLabelText('Work folder')).toHaveValue(cwd);

  fireEvent.click(within(tree().getByRole('link', { name: 'LLM query tools' }).closest('[data-item]')).getByRole('button', { name: '+ Prompt' }));
  expect(strip.getByRole('button', { name: 'Remove “LLM query tools”' })).toBeInTheDocument();
  await waitFor(() => expect(requests.filter(({ path }) => path === '/context').at(-1).body)
    .toEqual({ folderId: 'f_4351', references: [{ kind: 'libraryFolder', value: 'f_llm' }] }));

  fireEvent.change(form.getByLabelText('Prompt for Claude'), { target: { value: 'Fix the job list' } });
  await waitFor(() => expect(form.getByRole('button', { name: 'Start Claude' })).toHaveAttribute('aria-disabled', 'false'));
  fireEvent.click(form.getByRole('button', { name: 'Start Claude' }));

  expect(await screen.findByText(`Chat of new-1 in ${cwd}`)).toBeInTheDocument();
  expect(router.mockAddress()).toBe('/sessions/f/f_4351?session=new-1');
  // Permissions and effort are not chosen here, so the backend takes them from the settings of Claude
  expect(requests.find(({ path }) => path === '/start').body).toEqual({
    folderId: 'f_4351',
    references: [{ kind: 'libraryFolder', value: 'f_llm' }],
    prompt: 'Fix the job list',
    cwd,
    additionalDirectories: [],
    model: 'claude-opus-5-6',
    clientId: 'client-1',
  });
  expect(JSON.parse(sessionStorage.getItem('sessions.promptChips'))['new:f_4351']).toEqual({ added: [], left: [] });
});

test('a backend without the Sessions page gets a plain message', async () => {
  global.fetch = jest.fn(() => Promise.resolve({ ok: false, status: 404, json: () => Promise.reject(new SyntaxError('not JSON')) }));
  act(() => router.mockGoTo('/sessions'));
  render(<SessionsPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent('The running backend does not know the Sessions page yet');
});

// ---------- Undo ----------

const undoTokens = () => requests.filter(({ path }) => path === '/undo').map(({ body }) => body.undo);

function pressKey(keys) {
  act(() => document.activeElement?.blur());
  fireEvent.keyDown(window, { ctrlKey: true, ...keys });
}

/** Drags "A ping" onto a folder of the tree and waits for its notice. */
async function dragPingTo(name) {
  const dataTransfer = { setData: jest.fn(), setDragImage: jest.fn(), effectAllowed: '', dropEffect: '' };
  const row = screen.getByRole('link', { name: 'A ping' }).closest('[data-item]');
  const target = tree().getByRole('link', { name }).closest('[data-item]');
  fireEvent.dragStart(row, { dataTransfer });
  fireEvent.dragEnter(target, { dataTransfer });
  fireEvent.drop(target, { dataTransfer });
  fireEvent.dragEnd(row, { dataTransfer });
  expect(await screen.findByText(`Moved 1 session to “${name}”`)).toBeInTheDocument();
}

test('a change leaves the undo list only when the backend took it back, and a 409 ends all older undos', async () => {
  let moves = 0;
  answers['POST /move'] = () => ({ undo: `undo-${moves += 1}` });
  await showPage('/sessions/f/unsorted');
  await dragPingTo('LLM query tools');
  await dragPingTo('IdentLock');

  // A failure that is not a conflict keeps the change, so that the next Ctrl+Z tries it again
  answers['POST /undo'] = refusal(500, 'The backend failed');
  pressKey({ key: 'z', code: 'KeyZ' });
  expect(await screen.findByText('The backend failed.')).toBeInTheDocument();
  pressKey({ key: 'z', code: 'KeyZ' });
  expect(await screen.findByText('The backend failed.')).toBeInTheDocument();
  expect(undoTokens()).toEqual(['undo-2', 'undo-2']);

  answers['POST /undo'] = refusal(409, 'This change can no longer be undone');
  pressKey({ key: 'z', code: 'KeyZ' });
  expect(await screen.findByText('This change can no longer be undone. Older changes cannot be undone either.')).toBeInTheDocument();
  pressKey({ key: 'z', code: 'KeyZ' });
  expect(await screen.findByText('There is nothing to undo.')).toBeInTheDocument();
  expect(undoTokens()).toEqual(['undo-2', 'undo-2', 'undo-2']);
});

test('Ctrl+Z goes by the printed letter, also on QWERTZ, and by its place on a keyboard without Latin letters', async () => {
  answers['POST /move'] = { undo: 'undo-move' };
  // The change stays in the list after this failure, so that every Ctrl+Z sends it again
  answers['POST /undo'] = refusal(500, 'Not now');
  await showPage('/sessions/f/unsorted');
  await dragPingTo('LLM query tools');

  // On QWERTZ the key in the place of Z prints Y
  pressKey({ key: 'y', code: 'KeyZ' });
  pressKey({ key: 'Z', code: 'KeyZ', shiftKey: true });
  expect(undoTokens()).toEqual([]);

  pressKey({ key: 'z', code: 'KeyY' });
  expect(await screen.findByText('Not now.')).toBeInTheDocument();
  expect(undoTokens()).toEqual(['undo-move']);
  pressKey({ key: 'я', code: 'KeyZ' });
  expect(await screen.findByText('Not now.')).toBeInTheDocument();
  expect(undoTokens()).toEqual(['undo-move', 'undo-move']);
});

// ---------- Search ----------

test('a click on the folder that is open ends a search and the list of a sort', async () => {
  const folderName = '4351 Cross-workspace job permissions';
  await showPage('/sessions/f/f_4351');
  const searchbox = screen.getByRole('searchbox', { name: /Search sessions/ });
  const search = () => {
    fireEvent.change(searchbox, { target: { value: '4351' } });
    expect(screen.getByRole('heading', { name: 'Search: “4351”' })).toBeInTheDocument();
  };
  const expectFolder = () => {
    expect(screen.queryByRole('heading', { name: /Search:|Sorted by Claude/ })).toBeNull();
    expect(searchbox).toHaveValue('');
    expect(screen.getByRole('heading', { level: 1, name: folderName })).toBeInTheDocument();
  };

  search();
  fireEvent.click(tree().getByRole('link', { name: folderName }));
  expectFolder();

  // In the hits: the folder, and the folder of a session
  search();
  fireEvent.click(within(screen.getByRole('heading', { name: 'Folders (1)' }).closest('section')).getByRole('link', { name: folderName }));
  expectFolder();
  search();
  fireEvent.click(screen.getByRole('link', { name: `IdentLock › RestApi › Permissions › ${folderName}` }));
  expectFolder();

  // "Show them" after a sort
  const [[, onMessage]] = listenToWorkMessages.mock.calls;
  act(() => onMessage({ type: 'sessions-sort-progress', isRunning: true }));
  act(() => onMessage({ type: 'sessions-sort-progress', isRunning: false, placed: 1, runId: 'r1', canUndo: true }));
  // The end of a sort loads the library again
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
  fireEvent.click(screen.getByRole('button', { name: 'Show them' }));
  expect(screen.getByRole('heading', { name: 'Sorted by Claude in the last run' })).toBeInTheDocument();
  fireEvent.click(tree().getByRole('link', { name: folderName }));
  expectFolder();
});

// ---------- Sessions ----------

test('the about line: the same text only closes the dialog, and an empty one gives the line back to Claude', async () => {
  const changeS1 = change => library.sessions.map(each => (each.id === 's1' ? { ...each, ...change } : each));
  library = { ...library, sessions: changeS1({ aboutBy: 'user' }) };
  answers['PATCH /sessions/s1'] = () => {
    library = { ...library, sessions: changeS1({ about: null, aboutBy: null }) };
    return { undo: 'undo-about' };
  };
  await showPage('/sessions/f/f_4351');
  const openMenu = () => fireEvent.click(within(screen.getByRole('link', { name: 'Issue 4351 cross-workspace' }).closest('[data-item]')).getByRole('button', { name: 'More' }));
  const field = () => screen.queryByLabelText(/One plain sentence/);

  openMenu();
  expect(screen.queryByRole('menuitem', { name: 'Describe again with Claude' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Change the about line' }));
  expect(field()).toHaveValue('Finds why job lists miss other cases');
  expect(screen.getByText(/Leave it empty to let Claude write it again\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(field()).toBeNull());
  expect(changes()).toEqual([]);

  openMenu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Change the about line' }));
  fireEvent.change(field(), { target: { value: '  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Claude may write the about line of “Issue 4351 cross-workspace” again')).toBeInTheDocument();
  expect(changes()).toEqual([{ method: 'PATCH', path: '/sessions/s1', body: { about: '' } }]);
  openMenu();
  expect(screen.getByRole('menuitem', { name: 'Describe again with Claude' })).toBeInTheDocument();
});

test('the open chat stays when its session gets its task', async () => {
  const chat = 'Chat of s1 in C:\\Sources\\RestApi3';
  await showPage('/sessions/f/f_4351?session=s1');
  expect(await screen.findByText(chat)).toBeInTheDocument();
  expect(mockChatStarts.count).toBe(1);

  library = { ...library, sessions: library.sessions.map(each => (each.id === 's1' ? { ...each, linkedTask: { workspace: 'ws', key: '4351', desktop: 2 } } : each)) };
  const [[, onMessage]] = listenToWorkMessages.mock.calls;
  act(() => onMessage({ type: 'sessions-changed' }));
  expect(await screen.findByRole('link', { name: 'On desktop 2' })).toBeInTheDocument();
  expect(screen.getByText(chat)).toBeInTheDocument();
  expect(mockChatStarts.count).toBe(1);
});

// ---------- Folders that Claude may use ----------

test('folders that Claude may not use yet need a yes above Start, and other folders need a new yes', async () => {
  Object.defineProperty(window, 'crypto', { value: { randomUUID: () => 'client-2' }, configurable: true });
  const suggested = '/home/me/src/llm-tools-2';
  const chosen = '/home/me/src/llm-tools';
  answers['POST /context'] = body => ({
    text: '<session-library-context>…</session-library-context>',
    cwd: suggested,
    cwdSourceText: 'Where the newest session here ran.',
    additionalDirectories: ['/home/me/notes'],
    grants: [{ path: body.cwd || suggested, isWorkFolder: true }, { path: '/home/me/notes', isWorkFolder: false }],
    refused: [],
  });
  answers['POST /start'] = { sessionId: 'new-2', cwd: chosen, title: 'Plan the page' };
  await showPage('/sessions/f/f_llm?session=new&in=f_llm');
  const form = within(await screen.findByRole('region', { name: 'New Claude session' }));

  const note = await form.findByText(/Claude may not work in these folders yet/);
  expect(note).toHaveTextContent(`Claude may not work in these folders yet: ${suggested} (work folder), /home/me/notes. Starting allows them for new sessions in “LLM query tools” and its subfolders, until you remove them from the folder.`);
  expect(form.getByText(/Claude may also read/)).toHaveTextContent('Claude may also read: /home/me/notes');
  fireEvent.change(form.getByLabelText('Prompt for Claude'), { target: { value: 'Plan the page' } });
  const start = form.getByRole('button', { name: 'Start Claude' });
  expect(start).toHaveAttribute('aria-disabled', 'true');
  expect(form.getByText('Allow Claude in these folders first.')).toBeInTheDocument();
  const allow = form.getByRole('checkbox', { name: 'Allow Claude in these folders' });
  fireEvent.click(allow);
  expect(start).toHaveAttribute('aria-disabled', 'false');

  // Another work folder: the backend gets it, and the yes is gone
  fireEvent.change(form.getByLabelText('Work folder'), { target: { value: chosen } });
  await waitFor(() => expect(requests.filter(({ path }) => path === '/context').at(-1).body).toEqual({ folderId: 'f_llm', references: [], cwd: chosen }));
  await waitFor(() => expect(note).toHaveTextContent(`yet: ${chosen} (work folder)`));
  expect(allow).not.toBeChecked();
  expect(start).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(allow);
  expect(start).toHaveAttribute('aria-disabled', 'false');
  fireEvent.click(start);

  expect(await screen.findByText(`Chat of new-2 in ${chosen}`)).toBeInTheDocument();
  expect(requests.find(({ path }) => path === '/start').body).toEqual({
    folderId: 'f_llm',
    references: [],
    prompt: 'Plan the page',
    cwd: chosen,
    additionalDirectories: ['/home/me/notes'],
    allowFolders: true,
    model: 'claude-opus-5-6',
    clientId: 'client-2',
  });
});

test('a failed preparation and a folder that Claude may never use keep Start disabled', async () => {
  const cwd = '/home/me/src/llm-tools';
  const prepared = { text: '<session-library-context>…</session-library-context>', cwd, additionalDirectories: [], grants: [], refused: [] };
  answers['POST /context'] = prepared;
  await showPage('/sessions/f/f_llm?session=new&in=f_llm');
  const form = within(await screen.findByRole('region', { name: 'New Claude session' }));
  fireEvent.change(form.getByLabelText('Prompt for Claude'), { target: { value: 'Plan the page' } });
  const start = form.getByRole('button', { name: 'Start Claude' });
  await waitFor(() => expect(start).toHaveAttribute('aria-disabled', 'false'));

  // No guess from the chips: without the answer of the backend nothing starts
  answers['POST /context'] = refusal(500, 'The library could not be read');
  fireEvent.click(form.getByRole('button', { name: 'Remove “1 session here”' }));
  expect(await form.findByText('The library could not be read.')).toBeInTheDocument();
  expect(start).toHaveAttribute('aria-disabled', 'true');
  expect(form.getByText('What Claude gets is not ready. Press “Try again” above.')).toBeInTheDocument();

  answers['POST /context'] = { ...prepared, refused: [{ path: '/home/me', reason: 'This is your whole home folder.' }] };
  fireEvent.click(form.getByRole('button', { name: 'Try again' }));
  expect(await form.findByText('Claude may never work in these folders:')).toBeInTheDocument();
  expect(form.getByText('/home/me').closest('li')).toHaveTextContent('/home/me: This is your whole home folder.');
  expect(start).toHaveAttribute('aria-disabled', 'true');
  expect(form.getByText('Claude may never work in a folder above.')).toBeInTheDocument();
  fireEvent.click(start);
  expect(requests.some(({ path }) => path === '/start')).toBe(false);
});

test('a folder that Claude added can be confirmed on the folder card, and the backend can refuse it', async () => {
  const notes = { id: 'r_notes', kind: 'folder', value: '/home/me/notes', addedBy: 'claude' };
  library = { ...library, folders: library.folders.map(each => (each.id === 'f_4351' ? { ...each, references: [...each.references, notes] } : each)) };
  const address = '/folders/f_4351/references/r_notes';
  answers[`PATCH ${address}`] = { undo: 'undo-confirm' };
  await showPage('/sessions/f/f_4351');

  const confirm = screen.getByRole('button', { name: 'Confirm' });
  expect(confirm).toHaveAttribute('title', 'Lets new sessions in this folder read it');
  fireEvent.click(confirm);
  expect(await screen.findByText('New sessions of “4351 Cross-workspace job permissions” may read /home/me/notes')).toBeInTheDocument();
  expect(changes()).toEqual([{ method: 'PATCH', path: address, body: { confirm: true } }]);

  answers[`PATCH ${address}`] = refusal(400, 'Claude may never read your whole home folder');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  expect(await screen.findByText('Claude may never read your whole home folder.')).toBeInTheDocument();
  expect(toastOf('Claude may never read your whole home folder.')).toHaveClass('lib-toast-bad');

  // What its sessions worked on says what adding it does
  fireEvent.click(screen.getByRole('button', { name: 'Found in its sessions' }));
  expect(screen.getByRole('button', { name: '+ C:\\Sources\\RestApi3' }).title).toMatch(/\nAdds it as a reference\. New sessions here may then also read this folder\.$/);
  expect(screen.getByRole('button', { name: '+ fix/job-permissions' }).title).toMatch(/\nAdds it as a reference\. New sessions here are then told about it\.$/);
});
