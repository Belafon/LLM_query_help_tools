import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { countOf, describeAge } from '../work/workTexts';
import { endDrag, startDrag, useDropTarget } from './dragDrop';
import FolderCard from './FolderCard';
import { childrenOf, currentRoots, describePath, doneChildrenOf, findDropProblem, newestFirst, pathOf, shownChildren } from './libraryModel';
import { Highlighted, InlineName, StateDot } from './LibraryParts';
import { useLibraryPage } from './pageState';
import { DONE, UNSORTED } from './sessionsAddress';
import { describeDay, DONE_TEXTS, estimateSortTokens, firstLineOf } from './sessionsTexts';
import SessionList from './SessionList';
import { startSorting } from './sessionsApi';

const NEWEST_ON_OVERVIEW = 12;

const Crumb = ({ node, isLast }) => {
  const page = useLibraryPage();
  const { isOver, dropProps } = useDropTarget({
    problemOf: drag => findDropProblem(page.tree, drag, node.id),
    onDrop: drag => page.dropOn(drag, node.id),
  });
  return (
    <li className={isOver ? 'lib-drop' : ''} {...dropProps}>
      {isLast
        ? <span aria-current="page">{node.folder.name}</span>
        : <Link to={page.address.pathTo(node.id)} draggable={false} onClick={page.onFolderLink}>{node.folder.name}</Link>}
    </li>
  );
};

const Breadcrumbs = ({ node }) => {
  const page = useLibraryPage();
  const path = node ? pathOf(page.tree.byId, node.id) : [];
  return (
    <nav className="lib-crumbs" aria-label="Where this folder is">
      <ol>
        <li><Link to={page.address.pathTo(null)} draggable={false} onClick={page.onFolderLink}>All folders</Link></li>
        {path.map((each, index) => <Crumb key={each.id} node={each} isLast={index === path.length - 1} />)}
      </ol>
    </nav>
  );
};

/**
 * One line for a folder in the middle: name, first line of its description, count, last activity. "showDoneDay"
 * shows the day it was marked as done instead of the last activity. A folder that is done, or inside a done folder,
 * gets the tag "Done" where the list mixes them with current folders.
 */
const FolderRow = ({ node, showPath, showDoneDay }) => {
  const page = useLibraryPage();
  const { tree, search, now, renaming } = page;
  const { id, folder } = node;
  const isRenaming = renaming?.id === id && renaming.place === 'row';
  const { isOver, dropProps } = useDropTarget({
    problemOf: drag => findDropProblem(tree, drag, id),
    onDrop: drag => page.dropOn(drag, id),
  });
  const parentPath = pathOf(tree.byId, id).slice(0, -1).map(parent => parent.folder.name).join(' › ');
  return (
    <li
      className={`lib-folder-row ${isOver ? 'lib-drop' : ''}`}
      data-item={id}
      data-folder-id={id}
      draggable={!isRenaming}
      onDragStart={event => startDrag(event, { kind: 'folder', id }, folder.name)}
      onDragEnd={endDrag}
      {...dropProps}
    >
      <span className="lib-folder-icon" aria-hidden="true">▸</span>
      {isRenaming ? (
        <InlineName
          label={`New name of the folder ${folder.name}`}
          initial={folder.name}
          siblings={childrenOf(tree, node.parentId)}
          ownId={id}
          onSave={name => page.saveRename(node, name)}
          onCancel={page.stopRename}
        />
      ) : (
        <Link className="lib-folder-name" data-item-main="" to={page.address.pathTo(id)} draggable={false} onClick={page.onFolderLink}>
          <Highlighted text={folder.name} words={search?.words} />
        </Link>
      )}
      <span className="lib-folder-line work-muted">
        {showPath && node.isInDone && !showDoneDay && <span className="lib-tag lib-tag-done">Done</span>}
        {showPath && parentPath && <span className="work-small">in {parentPath} · </span>}
        <Highlighted text={firstLineOf(folder.description)} words={search?.words} />
      </span>
      <span className="lib-count">{countOf(node.count, 'session')}</span>
      <span className="work-small lib-folder-age" title={showDoneDay ? `Marked as done on ${describeDay(folder.doneAt)}` : undefined}>
        {showDoneDay ? `done ${describeDay(folder.doneAt)}` : node.lastActivityAt ? describeAge(node.lastActivityAt, now) : ''}
      </span>
      <StateDot node={node} />
    </li>
  );
};

const FolderRows = ({ nodes, heading, showPath, showDoneDay, newFolderParent }) => {
  const page = useLibraryPage();
  const { newFolder, tree } = page;
  const isAddingHere = newFolderParent !== undefined && newFolder?.place === 'folder' && newFolder.parentId === newFolderParent;
  if (!nodes.length && !isAddingHere) return null;
  return (
    <section className="lib-section">
      <div className="lib-section-head"><h2>{heading}</h2></div>
      <ul className="lib-rows">
        {isAddingHere && (
          <li className="lib-folder-row lib-folder-row-new">
            <span className="lib-folder-icon" aria-hidden="true">▸</span>
            <InlineName
              label="Name of the new folder. Enter saves it, Escape cancels"
              siblings={childrenOf(tree, newFolderParent)}
              onSave={name => page.saveNewFolder(newFolderParent, name, 'folder')}
              onCancel={page.stopNewFolder}
            />
          </li>
        )}
        {nodes.map(node => <FolderRow key={node.id} node={node} showPath={showPath} showDoneDay={showDoneDay} />)}
      </ul>
    </section>
  );
};

/** The done subfolders of a current folder, folded, after its current ones. */
const DoneFolderRows = ({ nodes }) => {
  const [isOpen, setIsOpen] = useState(false);
  if (!nodes.length) return null;
  return (
    <section className="lib-section lib-done-section">
      <div className="lib-section-head">
        <h2>
          <button type="button" className="work-link lib-done-toggle" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
            ✓ Done ({nodes.length}) {isOpen ? '▾' : '▸'}
          </button>
        </h2>
      </div>
      {isOpen && (
        <ul className="lib-rows">
          {nodes.map(node => <FolderRow key={node.id} node={node} showDoneDay />)}
        </ul>
      )}
    </section>
  );
};

/** The view of one folder. */
export const FolderView = ({ node }) => {
  const sessionHeading = `Sessions (${node.sessions.length}), newest first`;
  const inSubfolders = node.count - node.sessions.length;
  const emptyText = inSubfolders > 0
    ? `No session is directly in this folder. Its subfolders have ${countOf(inSubfolders, 'session')}.`
    : 'No session is in this folder yet. Drag sessions here, or start a new one with “New session here”.';
  return (
    <>
      <Breadcrumbs node={node} />
      <FolderCard node={node} />
      <FolderRows nodes={shownChildren(node)} heading={`Folders (${shownChildren(node).length})`} newFolderParent={node.id} />
      <DoneFolderRows nodes={doneChildrenOf(node)} />
      <SessionList key={node.id} sessions={node.sessions} heading={sessionHeading} emptyText={emptyText} />
    </>
  );
};

/** Shown instead of an empty tree when nothing is sorted yet. */
const FirstVisitCard = ({ count }) => {
  const page = useLibraryPage();
  const [isStarting, setIsStarting] = useState(false);
  const start = async () => {
    setIsStarting(true);
    try {
      const answer = await startSorting();
      page.setSort(answer?.isRunning != null ? answer : { isRunning: true });
    } catch (error) {
      page.notices.show({ text: error.message, isBad: true });
    }
    setIsStarting(false);
  };
  return (
    <section className="lib-card lib-first" aria-labelledby="lib-first-heading">
      <h1 id="lib-first-heading">{countOf(count, 'session is', 'sessions are')} not sorted yet</h1>
      <p>
        Claude can sort them into folders by project, area and task. It reads only short summaries of the sessions
        (Sonnet, {estimateSortTokens(count)} of your Claude limit). You can also create your own top folders first;
        Claude will use them.
      </p>
      <div className="lib-card-actions">
        {page.sort?.isRunning
          ? <span className="work-muted" role="status">Claude is sorting. The folders appear on the left while it works.</span>
          : (
            <button type="button" className="work-button work-button-main" aria-disabled={isStarting} onClick={() => !isStarting && start()}>
              {isStarting ? 'Starting…' : 'Sort them now'}
            </button>
          )}
        <button type="button" className="work-button" onClick={() => page.startNewFolder(null, 'tree')}>Create a top folder</button>
      </div>
    </section>
  );
};

/** /sessions: the top folders and the newest sessions from everywhere. */
export const Overview = () => {
  const page = useLibraryPage();
  const { tree } = page;
  const total = tree.sessionsById.size;
  const newest = [...tree.sessionsById.values()].sort(newestFirst).slice(0, NEWEST_ON_OVERVIEW);
  const summary = [countOf(total, 'session'), countOf(tree.byId.size, 'folder')].join(' in ');
  const roots = currentRoots(tree);
  return (
    <>
      <Breadcrumbs node={null} />
      <div className="lib-overview-head">
        <h1>All sessions</h1>
        <p className="work-muted">
          {summary}
          {tree.unsorted.length > 0 && <>, <Link to={page.address.pathTo(UNSORTED)} onClick={page.onFolderLink}>{tree.unsorted.length} not sorted yet</Link></>}
          {tree.doneRoots.length > 0 && <>, <Link to={page.address.pathTo(DONE)} onClick={page.onFolderLink}>{countOf(tree.doneRoots.length, 'done folder')}</Link></>}.
        </p>
      </div>
      {tree.roots.length === 0 && tree.unsorted.length > 0 && <FirstVisitCard count={tree.unsorted.length} />}
      <FolderRows nodes={roots} heading={`Top folders (${roots.length})`} />
      <SessionList key="overview" sessions={newest} heading="Newest sessions" showPath emptyText="There are no Claude sessions on this PC yet." />
    </>
  );
};

/** /sessions/f/unsorted */
export const UnsortedView = () => {
  const page = useLibraryPage();
  const { tree } = page;
  return (
    <>
      <Breadcrumbs node={null} />
      <section className="lib-card" aria-labelledby="lib-unsorted-heading">
        <div className="lib-card-head"><h1 id="lib-unsorted-heading">Not sorted yet</h1></div>
        <p className="lib-desc">
          {tree.unsorted.length
            ? `${countOf(tree.unsorted.length, 'session is', 'sessions are')} in no folder. Drag them onto a folder on the left, use “Move to…”, or let Claude sort them with the button at the top.`
            : 'Every session is in a folder.'}
        </p>
      </section>
      <SessionList key={UNSORTED} sessions={tree.unsorted} heading={`Sessions (${tree.unsorted.length}), newest first`} emptyText="Nothing to sort." />
    </>
  );
};

/** /sessions/f/done: the folders that the user marked as done, the newest first. */
export const DoneView = () => {
  const page = useLibraryPage();
  const { tree } = page;
  return (
    <>
      <Breadcrumbs node={null} />
      <section className="lib-card" aria-labelledby="lib-done-heading">
        <div className="lib-card-head"><h1 id="lib-done-heading">✓ Done</h1></div>
        <p className="lib-desc">{tree.doneRoots.length ? DONE_TEXTS.viewIntro : DONE_TEXTS.empty}</p>
      </section>
      <FolderRows nodes={tree.doneRoots} heading={`Done folders (${tree.doneRoots.length}), the newest first`} showPath showDoneDay />
    </>
  );
};

export const MissingFolder = () => {
  const { address } = useLibraryPage();
  return (
    <div className="lib-message-box" role="status">
      <h1>This folder does not exist any more</h1>
      <p className="work-muted">It was deleted, or the change that made it was undone.</p>
      <Link to={address.pathTo(null)}>Show all folders</Link>
    </div>
  );
};

/** The hits of the search, from everywhere. The tree on the left shows only the folders with hits. */
export const SearchResults = ({ search, query }) => {
  const sessionHeading = search.sessionHits.length ? `Sessions (${search.sessionHits.length}), newest first` : 'Sessions';
  return (
    <>
      <div className="lib-overview-head">
        <h1>Search: “{query.trim()}”</h1>
        <p className="work-muted">
          {search.folderHits.length || search.sessionHits.length
            ? `${countOf(search.folderHits.length, 'folder')} and ${countOf(search.sessionHits.length, 'session')}. Escape in the search field clears it.`
            : 'Nothing found. Search looks in folder names and descriptions, session titles and about lines, task numbers, PRs, branches and paths.'}
        </p>
      </div>
      <FolderRows nodes={search.folderHits} heading={`Folders (${search.folderHits.length})`} showPath />
      {search.sessionHits.length > 0 && <SessionList key={`search ${query}`} sessions={search.sessionHits} heading={sessionHeading} showPath />}
    </>
  );
};

/** "Show them" after a sort: what the last run placed and made. */
export const RunResults = ({ runId, onClose }) => {
  const page = useLibraryPage();
  const { tree } = page;
  const sessions = [...tree.sessionsById.values()].filter(session => session.placedInRun === runId).sort(newestFirst);
  const folders = [...tree.byId.values()].filter(node => node.folder.createdInRun === runId)
    .sort((a, b) => describePath(tree.byId, a.id).localeCompare(describePath(tree.byId, b.id)));
  return (
    <>
      <div className="lib-overview-head">
        <h1>Sorted by Claude in the last run</h1>
        <p className="work-muted">
          {countOf(sessions.length, 'session')} placed, {countOf(folders.length, 'new folder')}.{' '}
          <button type="button" className="work-link" onClick={onClose}>Show all folders again</button>
        </p>
      </div>
      <FolderRows nodes={folders} heading={`New folders (${folders.length})`} showPath />
      <SessionList key={`run ${runId}`} sessions={sessions} heading={`Placed sessions (${sessions.length})`} showPath emptyText="Its sessions were moved again or undone." />
    </>
  );
};
