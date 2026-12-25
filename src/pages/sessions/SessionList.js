import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { isTextField } from '../work/shortcuts/textField';
import SmallMenu from '../work/SmallMenu';
import { StatusLabel } from '../work/TaskRow';
import { desktopPath } from '../work/workPaths';
import { countOf, describeAge } from '../work/workTexts';
import { chipFromSession } from './contextChips';
import { endDrag, startDrag } from './dragDrop';
import { describePath } from './libraryModel';
import { Highlighted } from './LibraryParts';
import { useLibraryPage } from './pageState';
import { lastPartOf } from './references';
import { UNSORTED } from './sessionsAddress';
import { sessionStateOf, shorten } from './sessionsTexts';

const SHOWN_AT_ONCE = 100;

/** Where it ran, its tasks, PRs and branches. Plain labels: the menu and the chat have the actions. */
const SessionTags = ({ session }) => {
  const { cwd, tasks = [], pullRequests = [], branches = [], worktrees = [], linkedTask } = session;
  const allBranches = [...new Set([...branches, ...worktrees.map(({ branch }) => branch).filter(Boolean)])];
  if (!cwd && !tasks.length && !pullRequests.length && !allBranches.length && !linkedTask) return null;
  return (
    <ul className="lib-tags" aria-label="Where it ran and what it is about">
      {cwd && <li className="lib-tag" title={`Ran in ${cwd}`}>{lastPartOf(cwd)}</li>}
      {tasks.map(number => <li key={`t${number}`} className="lib-tag" title={`DevOps task ${number}`}>#{number}</li>)}
      {pullRequests.map(number => <li key={`p${number}`} className="lib-tag" title={`Pull request ${number}`}>PR {number}</li>)}
      {allBranches.map(branch => <li key={`b${branch}`} className="lib-tag lib-tag-branch" title={`Branch ${branch}`}>{shorten(branch, 30)}</li>)}
      {linkedTask?.desktop && (
        <li className="lib-tag lib-tag-link">
          <Link to={desktopPath(linkedTask.workspace, linkedTask.desktop, linkedTask.key)} draggable={false} title="The task of this session on its desktop">
            On desktop {linkedTask.desktop}
          </Link>
        </li>
      )}
    </ul>
  );
};

const SessionRow = ({ session, isSelected, isSelecting, onSelect, dragIdsOf, showPath }) => {
  const page = useLibraryPage();
  const { tree, search, now, address, chatView } = page;
  const { id, title, about, folderId, lastActivityAt } = session;
  const shownTitle = title || 'Session without a title';
  const state = sessionStateOf(session);
  const isChatOpen = chatView?.kind === 'session' && chatView.session.id === id;
  const isInFolder = tree.byId.has(folderId);

  return (
    <li
      className={`lib-session ${isSelected ? 'lib-session-selected' : ''} ${isSelecting ? 'lib-selecting' : ''}`}
      data-item={id}
      aria-current={isChatOpen ? 'true' : undefined}
      draggable
      onDragStart={event => {
        const ids = dragIdsOf(id);
        startDrag(event, { kind: 'sessions', ids }, ids.length === 1 ? shownTitle : countOf(ids.length, 'session'));
      }}
      onDragEnd={endDrag}
    >
      <input
        type="checkbox"
        className="lib-check"
        checked={isSelected}
        aria-label={`Select “${shorten(shownTitle, 60)}”`}
        title="Select. Shift selects all in between"
        onChange={event => onSelect(id, { isRange: event.nativeEvent.shiftKey })}
      />
      <Link
        className="lib-session-title"
        data-item-main=""
        to={address.sessionPath(id)}
        draggable={false}
        title={`${shownTitle}\nOpen its chat. Ctrl+click or Shift+click selects it`}
        onClick={event => {
          if (!event.ctrlKey && !event.metaKey && !event.shiftKey) return;
          event.preventDefault();
          onSelect(id, { isRange: event.shiftKey });
        }}
      >
        <Highlighted text={shownTitle} words={search?.words} />
      </Link>
      <span className="lib-session-when">
        {state && <StatusLabel kind={state.kind}>{state.text}</StatusLabel>}
        <span className="work-small" title={lastActivityAt ? `Last activity ${new Date(lastActivityAt).toLocaleString()}` : undefined}>
          {lastActivityAt ? describeAge(lastActivityAt, now) : ''}
        </span>
      </span>
      <p className="lib-session-about">
        {about ? <Highlighted text={about} words={search?.words} /> : <span className="lib-no-about">No about line yet</span>}
      </p>
      {showPath && (
        <p className="lib-session-path work-small">
          {isInFolder
            ? <>In <Link to={address.pathTo(folderId)} draggable={false} onClick={page.onFolderLink}>{describePath(tree.byId, folderId)}</Link>{tree.byId.get(folderId).isInDone && <span className="lib-tag lib-tag-done">Done</span>}</>
            : <>In <Link to={address.pathTo(UNSORTED)} draggable={false} onClick={page.onFolderLink}>Not sorted yet</Link></>}
        </p>
      )}
      <SessionTags session={session} />
      <div className="lib-session-actions">
        {page.addToPrompt && (
          <button type="button" className="work-link" title={`Add this session to ${page.promptName}`} onClick={() => page.addToPrompt([chipFromSession(session)])}>
            Add to prompt
          </button>
        )}
        <button type="button" className="work-link" onClick={() => page.openMove({ kind: 'sessions', ids: [id] })}>Move to…</button>
        <SmallMenu label="More" actions={page.sessionActions(session)} />
      </div>
    </li>
  );
};

/** The buttons for the selected sessions. They stay in the line of the heading, so nothing below moves. */
const SelectionBar = ({ ids, onClear }) => {
  const page = useLibraryPage();
  return (
    <div className="lib-selection" role="group" aria-label="Selected sessions">
      <span>{countOf(ids.length, 'session')} selected</span>
      <button type="button" className="work-link" onClick={() => page.openMove({ kind: 'sessions', ids })}>Move to…</button>
      {page.addToPrompt && (
        <button type="button" className="work-link" onClick={() => page.addToPrompt(ids.map(id => page.tree.sessionsById.get(id)).filter(Boolean).map(chipFromSession))}>
          Add to prompt
        </button>
      )}
      <button type="button" className="work-link" onClick={onClear}>Clear the selection</button>
    </div>
  );
};

/**
 * Sessions as rows, with selection: the checkboxes, Ctrl+click and Shift+click. "heading" names the list.
 * "showPath" adds the folder of each session, for lists from everywhere. Give it a "key" of its place, so that a
 * selection does not move to another folder.
 */
const SessionList = ({ sessions, heading, showPath, emptyText }) => {
  const [selected, setSelected] = useState(() => new Set());
  const [shownCount, setShownCount] = useState(SHOWN_AT_ONCE);
  const anchor = useRef(null);
  const ids = sessions.map(({ id }) => id);
  // Sessions that left the list, for example moved by another window, are no longer selected
  const selectedIds = ids.filter(id => selected.has(id));

  const select = (id, { isRange }) => {
    const next = new Set(selectedIds);
    const [from, to] = [ids.indexOf(anchor.current), ids.indexOf(id)];
    if (isRange && from !== -1 && to !== -1) {
      ids.slice(Math.min(from, to), Math.max(from, to) + 1).forEach(each => next.add(each));
    } else {
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchor.current = id;
    }
    setSelected(next);
  };
  const dragIdsOf = id => (selected.has(id) ? selectedIds : [id]);
  const clear = () => setSelected(new Set());

  return (
    <section className="lib-section">
      <div className="lib-section-head">
        <h2>{heading}</h2>
        {selectedIds.length > 0 && <SelectionBar ids={selectedIds} onClear={clear} />}
      </div>
      {sessions.length === 0 ? <p className="work-empty">{emptyText}</p> : (
        <ul
          className="lib-rows"
          onKeyDown={event => {
            if (event.key === 'Escape' && selectedIds.length && !isTextField(event.target) && !event.target.closest('[data-menu]')) clear();
          }}
        >
          {sessions.slice(0, shownCount).map(session => (
            <SessionRow
              key={session.id}
              session={session}
              isSelected={selected.has(session.id)}
              isSelecting={selectedIds.length > 0}
              onSelect={select}
              dragIdsOf={dragIdsOf}
              showPath={showPath}
            />
          ))}
        </ul>
      )}
      {sessions.length > shownCount && (
        <button type="button" className="work-link lib-more" onClick={() => setShownCount(count => count + SHOWN_AT_ONCE)}>
          Show {Math.min(SHOWN_AT_ONCE, sessions.length - shownCount)} more of {sessions.length - shownCount}
        </button>
      )}
    </section>
  );
};

export default SessionList;
