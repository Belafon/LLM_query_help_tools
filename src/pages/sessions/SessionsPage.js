import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import ShortcutHints from '../work/shortcuts/ShortcutHints';
import ShortcutsDialog from '../work/shortcuts/ShortcutsDialog';
import { isTextField } from '../work/shortcuts/textField';
import useCurrentTime from '../work/useCurrentTime';
import useStoredFlags from '../work/useStoredFlags';
import AboutDialog from './AboutDialog';
import ChatPanel from './ChatPanel';
import { baseChipsOf, visibleChips } from './contextChips';
import FolderTree from './FolderTree';
import { buildTree, findWorkFolder, pathOf, TOP_LEVEL } from './libraryModel';
import { searchLibrary } from './librarySearch';
import { DoneView, FolderView, MissingFolder, Overview, RunResults, SearchResults, UnsortedView } from './MiddleViews';
import MoveDialog from './MoveDialog';
import { newPromptName } from './NewSessionForm';
import {
  chatTarget, findStarted, LibraryContext, newSessionTarget, readTabText, rememberStarted, useFocusRequest, useFoldState,
  useNotices, usePromptChoices, useStoredFlag, writeTabText,
} from './pageState';
import { DONE, NEW_SESSION, readAddress, sessionsPath, UNSORTED } from './sessionsAddress';
import { changeFolder, createFolder, describeAgain, moveSessions, openFolder, undoSorting } from './sessionsApi';
import { describeMove, describeSortResult, PAGE_SHORTCUTS } from './sessionsTexts';
import TopBar from './TopBar';
import useLibrary from './useLibrary';
import '../work/WorkPage.css';
import '../work/WorkDialog.css';
import '../work/StartSession.css';
import '../work/chat/SessionChat.css';
import './SessionsPage.css';

const treeSelector = id => `[data-part="sessionTree"] [data-item="${id}"] [data-item-main]`;
const SELECTORS = {
  tree: treeSelector,
  card: id => `.lib-card[data-folder-id="${id}"] .lib-rename`,
  row: id => `[data-part="folder"] [data-item="${id}"] [data-item-main]`,
  folder: id => `[data-part="folder"] [data-item="${id}"] [data-item-main]`,
};

const isLatinLetter = key => /^[a-z]$/i.test(key || '');

/**
 * Ctrl+Z as printed on the key, so that it works on QWERTZ too. Only a layout without Latin letters, for example
 * Cyrillic, uses the place of Z on the keyboard.
 */
const isUndoKey = event => event.ctrlKey && !event.shiftKey
  && (isLatinLetter(event.key) ? event.key.toLowerCase() === 'z' : event.code === 'KeyZ');

const isPlainClick = event => event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;

/** The button that opened a dialog is often gone after the change. The keyboard then continues here. */
function focusIfLost(element) {
  if (element && document.activeElement === document.body) element.focus({ preventScroll: true });
}

const Toast = ({ notice, hideAfterMs, onHide }) => {
  const [isHeld, setIsHeld] = useState(false);
  // Errors stay until they are read and closed
  const isSticky = notice.isSticky || notice.isBad;
  useEffect(() => {
    if (isSticky || isHeld) return undefined;
    const timer = setTimeout(onHide, hideAfterMs);
    return () => clearTimeout(timer);
  }, [isSticky, isHeld, hideAfterMs, onHide]);
  return (
    <div
      className={`lib-toast ${notice.isBad ? 'lib-toast-bad' : ''}`}
      data-part="message"
      onMouseEnter={() => setIsHeld(true)}
      onMouseLeave={() => setIsHeld(false)}
      onFocus={() => setIsHeld(true)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsHeld(false);
      }}
    >
      <span className="lib-toast-text">{notice.text}</span>
      {notice.actions?.map(action => (
        <button key={action.label} type="button" className="work-link" onClick={action.run}>{action.label}</button>
      ))}
      <button type="button" className="work-link lib-toast-close" aria-label="Hide this message" title="Hide" onClick={onHide}>×</button>
    </div>
  );
};

function useAddress(tree, hasData) {
  const { folderId: folderParam } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { folderId, chat, chatParams } = readAddress(folderParam, searchParams);

  const address = {
    folderId,
    chat,
    pathTo: id => sessionsPath(id, chatParams),
    sessionPath: id => sessionsPath(folderId, { session: id }),
    openFolder: id => navigate(sessionsPath(id, chatParams)),
    openSession: id => navigate(sessionsPath(folderId, { session: id })),
    openNewSession: forFolderId => navigate(sessionsPath(folderId, { session: NEW_SESSION, in: forFolderId })),
    hideChat: () => navigate(sessionsPath(folderId)),
    replaceChat: session => navigate(sessionsPath(folderId, { session }), { replace: true }),
  };

  let chatView = null;
  if (chat?.kind === 'new') {
    // A deleted folder cannot get the session any more
    chatView = { kind: 'new', folderId: chat.folderId && (tree.byId.has(chat.folderId) || !hasData) ? chat.folderId : null };
  } else if (chat?.kind === 'session') {
    const listed = tree.sessionsById.get(chat.id);
    const started = findStarted(chat.id);
    // The folder stays as it was at the start, because another spelling of it would open the chat again
    const session = listed && started ? { ...listed, cwd: started.cwd || listed.cwd } : listed || started;
    if (session) chatView = { kind: 'session', session };
    else if (hasData) chatView = { kind: 'unknown' };
  }
  return { address, chatView };
}

/**
 * The Sessions page: a library of all Claude sessions on this PC, sorted into folders. Left the folders, in the
 * middle the open folder or the search, right the chat or the form for a new session. See
 * user_data/cockpit/sessions-page.md.
 */
const SessionsPage = () => {
  const library = useLibrary();
  const { data, sort, reload } = library;
  const tree = useMemo(() => buildTree(data?.folders, data?.sessions), [data]);
  const { address, chatView } = useAddress(tree, Boolean(data));
  const { folderId } = address;
  const [query, setQuery] = useState('');
  const search = useMemo(() => searchLibrary(tree, query), [tree, query]);
  const [runFilter, setRunFilter] = useState(null);
  const now = useCurrentTime();
  const fold = useFoldState();
  const choices = usePromptChoices();
  const notices = useNotices(reload);
  const requestFocus = useFocusRequest();
  const [dialog, setDialog] = useState(null);
  const isDialogOpen = useRef(false);
  const hadDialog = useRef(false);
  const [renaming, setRenaming] = useState(null);
  const [newFolder, setNewFolder] = useState(null);
  const [isTreeHidden, setIsTreeHidden] = useStoredFlag('sessions.treeHidden');
  const [isTreeOut, setIsTreeOut] = useState(false);
  const [{ areHintsHidden }, toggleShortcutFlag] = useStoredFlags('work-shortcuts');
  const frameRef = useRef(null);
  const searchRef = useRef(null);

  // ---------- dialogs ----------

  const openDialog = useCallback((Dialog, props) => {
    hadDialog.current = true;
    isDialogOpen.current = true;
    setDialog({ Dialog, props });
  }, []);
  const closeDialog = useCallback(() => {
    isDialogOpen.current = false;
    setDialog(null);
  }, []);
  const hasOpenDialog = () => isDialogOpen.current;
  useEffect(() => {
    if (!dialog && hadDialog.current) focusIfLost(frameRef.current);
  }, [dialog]);

  const toggleHints = () => toggleShortcutFlag('areHintsHidden');
  const showShortcuts = () => {
    if (!hasOpenDialog()) openDialog(ShortcutsDialog, { areHintsHidden, onToggleHints: toggleHints, extraGroups: PAGE_SHORTCUTS });
  };

  // ---------- changes ----------

  /**
   * Sends one change, loads the library again and shows what was done, with Undo when the backend sent an undo
   * token. "describe" is a text or a function of the answer. Returns { ok, answer, error }.
   */
  const runChange = async (send, describe, { showsOwnError, after, actions } = {}) => {
    let answer;
    try {
      answer = await send();
    } catch (error) {
      if (!showsOwnError) notices.show({ text: error.message, isBad: true });
      if (error.isConflict) reload();
      return { ok: false, error };
    }
    after?.(answer);
    await reload();
    notices.remember(typeof describe === 'function' ? describe(answer) : describe, answer?.undo, actions);
    return { ok: true, answer };
  };

  const nameOf = id => (id === UNSORTED ? '“Not sorted yet”' : id === TOP_LEVEL ? 'the top level' : `“${tree.byId.get(id)?.folder.name || 'the folder'}”`);

  /** Marks a folder as done (it moves to "Done" and keeps its place) or reopens it. "node" is the folder's node. */
  const markDone = (node, done, options = {}) => runChange(
    () => changeFolder(node.id, { done }),
    done
      ? `Marked “${node.folder.name}” as done. It is now under “Done” at the bottom of the folders.`
      : `Reopened “${node.folder.name}”. It is back among the current folders.`,
    // The tree shows where it went
    { ...options, after: () => fold.openAll(done ? [DONE] : pathOf(tree.byId, node.parentId).map(each => each.id)) },
  );

  const dropOn = (drag, targetId, options = {}) => {
    if (targetId === DONE) {
      const node = tree.byId.get(drag.id);
      return node ? markDone(node, true, options) : Promise.resolve({ ok: false });
    }
    if (drag.kind === 'sessions') {
      const openTarget = targetId !== UNSORTED && targetId !== folderId ? [{ label: 'Open it', run: () => address.openFolder(targetId) }] : [];
      return runChange(
        () => moveSessions(drag.ids, targetId === UNSORTED ? null : targetId),
        describeMove(drag.ids.length, nameOf(targetId)),
        { ...options, actions: openTarget },
      );
    }
    const node = tree.byId.get(drag.id);
    // The tree shows where the folder went
    if (targetId) fold.openAll(pathOf(tree.byId, targetId).map(each => each.id));
    // A done folder stays done where it goes, so the notice offers to reopen it
    const reopen = node?.isDone ? [{ label: 'Reopen it', run: () => markDone(node, false) }] : [];
    return runChange(
      () => changeFolder(drag.id, { parentId: targetId }),
      `Moved “${node?.folder.name}” to ${nameOf(targetId)}${node?.isDone ? '. It is still done' : ''}`,
      { ...options, actions: reopen },
    );
  };

  const openOnDisk = async path => {
    try {
      await openFolder(path);
    } catch (error) {
      notices.show({ text: error.message, isBad: true });
    }
  };

  const copyText = async (text, doneText) => {
    try {
      await navigator.clipboard.writeText(text);
      notices.show({ text: doneText });
    } catch {
      notices.show({ text: `The browser did not allow copying. The text is: ${text}`, isBad: true });
    }
  };

  const sessionActions = session => [
    { label: 'Change the about line', run: () => openDialog(AboutDialog, { session }) },
    session.aboutBy !== 'user' && {
      label: 'Describe again with Claude',
      run: () => {
        notices.show({ text: 'Claude writes a new about line…', isSticky: true });
        runChange(() => describeAgain(session.id), answer => (answer?.about ? `New about line: ${answer.about}` : 'Claude wrote a new about line.'));
      },
    },
    { label: 'Copy its id', run: () => copyText(session.id, `Copied the id ${session.id}`) },
    session.cwd && { label: 'Open the folder where it ran', run: () => openOnDisk(session.cwd) },
    session.cwd && {
      label: 'Continue in a terminal',
      run: () => copyText(
        `cd "${session.cwd}"; claude --resume ${session.id}`,
        session.isOpen
          ? 'Copied the command. The session is still open somewhere: end it there first, or use “Continue in a terminal” at the top of its chat.'
          : 'Copied the command. Paste it into a terminal.',
      ),
    },
  ].filter(Boolean);

  // ---------- names of folders ----------

  const startRename = (id, place) => {
    setNewFolder(null);
    setRenaming({ id, place });
  };
  const stopRename = () => {
    const was = renaming;
    setRenaming(null);
    if (was) requestFocus(SELECTORS[was.place](was.id));
  };
  const saveRename = async (node, name) => {
    const { ok, error } = await runChange(() => changeFolder(node.id, { name }), `Renamed “${node.folder.name}” to “${name}”`, { showsOwnError: true });
    if (!ok) return error.message;
    stopRename();
    return '';
  };

  const startNewFolder = (parentId, place) => {
    setRenaming(null);
    setNewFolder({ parentId, place });
    if (place === 'tree') {
      if (parentId) fold.openAll([parentId]);
      setIsTreeHidden(false);
      setIsTreeOut(true);
    }
  };
  const stopNewFolder = () => setNewFolder(null);
  const saveNewFolder = async (parentId, name, place) => {
    const { ok, error, answer } = await runChange(() => createFolder({ parentId, name }), `Created the folder “${name}”`, { showsOwnError: true });
    if (!ok) return error.message;
    setNewFolder(null);
    if (parentId) fold.openAll(pathOf(tree.byId, parentId).map(each => each.id));
    const id = answer?.folder?.id;
    if (id) requestFocus(SELECTORS[place === 'tree' ? 'tree' : 'folder'](id));
    return '';
  };

  // ---------- chips above a prompt ----------

  const formFolderOf = target => {
    const id = target.slice('new:'.length);
    return id === 'none' ? null : id;
  };
  const baseOf = target => {
    if (!target.startsWith('new:')) return [];
    const formFolderId = formFolderOf(target);
    const cwd = choices.choiceOf(target).cwd || (formFolderId && findWorkFolder(tree.byId, formFolderId)?.path) || '';
    return baseChipsOf(tree, formFolderId, cwd);
  };
  const promptChips = target => {
    const base = baseOf(target);
    const choice = choices.choiceOf(target);
    return { base, choice, chips: visibleChips(base, choice) };
  };
  const addChipsTo = (target, chips) => choices.add(target, chips, baseOf(target));
  const removeChipFrom = (target, key) => choices.remove(target, key);

  const promptTarget = chatView?.kind === 'new' ? newSessionTarget(chatView.folderId) : chatView?.kind === 'session' ? chatTarget(chatView.session.id) : null;
  const addToPrompt = promptTarget && (chips => {
    addChipsTo(promptTarget, chips);
    notices.show({ text: chips.length === 1 ? `Added “${chips[0].label}” to ${chatView.kind === 'new' ? 'what Claude gets' : 'your next prompt'}` : `Added ${chips.length} items` });
  });

  /** "Start a new session with a summary" in a chat: the form in the folder of that session, with its question. */
  const startNewFrom = (session, question, chips) => {
    const formFolderId = tree.byId.has(session.folderId) ? session.folderId : null;
    const target = newSessionTarget(formFolderId);
    addChipsTo(target, chips);
    if (question?.trim()) {
      const draft = readTabText(newPromptName(formFolderId));
      writeTabText(newPromptName(formFolderId), [draft, question.trim()].filter(Boolean).join('\n\n'));
    }
    address.openNewSession(formFolderId);
  };

  const showStarted = started => {
    rememberStarted(started);
    address.replaceChat(started.id);
    reload();
  };

  // ---------- sorting ----------

  const undoSort = async () => {
    notices.show({ text: 'Undoing the last sort…' });
    try {
      await undoSorting();
      setRunFilter(null);
      await reload();
      notices.show({ text: 'The last sort is undone. Its sessions are not sorted again.' });
    } catch (error) {
      notices.show({ text: error.message, isBad: true });
    }
  };

  const wasSorting = useRef(Boolean(sort?.isRunning));
  useEffect(() => {
    const isSorting = Boolean(sort?.isRunning);
    if (wasSorting.current && !isSorting && sort) {
      const actions = [
        sort.runId && sort.placed > 0 && { label: 'Show them', run: () => { setQuery(''); setRunFilter(sort.runId); } },
        sort.placed > 0 && sort.canUndo !== false && { label: 'Undo', run: undoSort },
      ].filter(Boolean);
      notices.show({ text: describeSortResult(sort), isSticky: true, isBad: Boolean(sort.problem) && !sort.placed, actions });
      reload();
    }
    wasSorting.current = isSorting;
    // Only a change of the state of sorting shows its result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort]);

  // ---------- where the user is ----------

  // A done folder is shown under "Done", from the done folder down
  const { openAll } = fold;
  useEffect(() => {
    if (!folderId || !tree.byId.has(folderId)) return;
    const path = pathOf(tree.byId, folderId);
    const inDone = path.filter(node => node.isInDone);
    openAll(inDone.length ? [DONE, ...inDone.slice(0, -1).map(node => node.id)] : path.slice(0, -1).map(node => node.id));
  }, [folderId, tree, openAll]);

  // Another folder ends a search and the list of a sort, and closes the folders in a narrow window
  useEffect(() => {
    setQuery('');
    setRunFilter(null);
    setIsTreeOut(false);
    setRenaming(null);
  }, [folderId]);

  // The address stays the same for the folder that is open already, so its links end the search themselves
  const onFolderLink = event => {
    if (!isPlainClick(event)) return;
    setQuery('');
    setRunFilter(null);
    setIsTreeOut(false);
  };

  // ---------- keys of this page: / search, F2 rename, Ctrl+Z undo ----------

  const keyActions = useRef(null);
  keyActions.current = {
    search: () => {
      searchRef.current?.focus();
      searchRef.current?.select();
    },
    rename: active => {
      const id = active?.closest?.('[data-folder-id]')?.dataset.folderId || (tree.byId.has(folderId) ? folderId : null);
      if (!id) return false;
      const place = active?.closest?.('[data-part="sessionTree"]') ? 'tree' : active?.closest?.('.lib-folder-row') ? 'row' : 'card';
      startRename(id, place);
      return true;
    },
    undo: () => notices.undoNewest(),
  };
  useEffect(() => {
    const onKeyDown = event => {
      if (event.defaultPrevented || isDialogOpen.current || event.altKey || event.metaKey) return;
      const active = document.activeElement;
      if (isTextField(active) || active?.closest?.('[data-menu]')) return;
      // For example the launcher, which lies above every page of this app
      if (active !== document.body && !frameRef.current?.contains(active)) return;
      const actions = keyActions.current;
      const isSlash = !event.ctrlKey && (event.key === '/' || (event.code === 'Slash' && !event.shiftKey));
      if (isSlash) {
        event.preventDefault();
        actions.search();
      } else if (event.key === 'F2' && !event.ctrlKey && !event.shiftKey) {
        if (actions.rename(active)) event.preventDefault();
      } else if (isUndoKey(event)) {
        event.preventDefault();
        actions.undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ---------- what the middle shows ----------

  let middle;
  let middleKey;
  if (search) {
    middle = <SearchResults search={search} query={query} />;
    middleKey = 'search';
  } else if (runFilter) {
    middle = <RunResults runId={runFilter} onClose={() => setRunFilter(null)} />;
    middleKey = `run ${runFilter}`;
  } else if (!folderId) {
    middle = <Overview />;
    middleKey = 'overview';
  } else if (folderId === UNSORTED) {
    middle = <UnsortedView />;
    middleKey = UNSORTED;
  } else if (folderId === DONE) {
    middle = <DoneView />;
    middleKey = DONE;
  } else if (tree.byId.has(folderId)) {
    middle = <FolderView node={tree.byId.get(folderId)} />;
    middleKey = folderId;
  } else {
    middle = <MissingFolder />;
    middleKey = 'missing';
  }

  const value = {
    data,
    tree,
    devops: data?.devops || null,
    now,
    sort,
    setSort: library.setSort,
    unsortedCount: data?.unsortedCount ?? tree.unsorted.length,
    reload,
    address,
    onFolderLink,
    chatView,
    query,
    setQuery,
    search,
    searchRef,
    fold,
    choices,
    notices,
    requestFocus,
    openDialog,
    hasOpenDialog,
    showShortcuts,
    runChange,
    markDone,
    dropOn,
    openMove: drag => openDialog(MoveDialog, { drag }),
    openOnDisk,
    sessionActions,
    renaming,
    startRename,
    stopRename,
    saveRename,
    newFolder,
    startNewFolder,
    stopNewFolder,
    saveNewFolder,
    promptChips,
    addChipsTo,
    removeChipFrom,
    addToPrompt,
    promptName: chatView?.kind === 'new' ? 'the new session' : 'your next prompt',
    startNewFrom,
    showStarted,
    isTreeHidden,
    setIsTreeHidden,
    isTreeOut,
    setIsTreeOut,
  };

  const pageClasses = [
    'work-page', 'lib-page',
    isTreeHidden && 'lib-tree-hidden',
    isTreeOut && 'lib-tree-out',
    chatView && 'lib-with-chat',
  ].filter(Boolean).join(' ');

  return (
    <LibraryContext.Provider value={value}>
      <div className={pageClasses} ref={frameRef} tabIndex={-1}>
        <TopBar />
        {library.failure && (
          <div className="work-problem lib-problem" role="alert">
            <p>{library.failure}</p>
            {data && <p>The sessions below were loaded earlier. Later changes are missing.</p>}
          </div>
        )}
        {data?.problem && <p className="lib-note work-small">{data.problem}</p>}
        {!data && !library.failure && <p className="lib-message" role="status">Reading your Claude sessions…</p>}
        {data && (
          <div className="lib-body">
            <FolderTree />
            {/* Another folder starts at its top; a background reload keeps the scroll position */}
            <div className="lib-main" data-part="folder" key={middleKey}>
              <div className="lib-main-content">{middle}</div>
            </div>
            {chatView && <ChatPanel view={chatView} />}
          </div>
        )}
        <div className="work-page-end">
          <div className="lib-toast-place" role="status">
            {notices.notice && <Toast key={notices.notice.id} notice={notices.notice} hideAfterMs={notices.hideAfterMs} onHide={notices.hide} />}
          </div>
          <ShortcutHints frameRef={frameRef} onShowAll={showShortcuts} isHidden={areHintsHidden} onHide={toggleHints} />
        </div>
        {dialog && <dialog.Dialog {...dialog.props} onClose={closeDialog} />}
      </div>
    </LibraryContext.Provider>
  );
};

export default SessionsPage;
