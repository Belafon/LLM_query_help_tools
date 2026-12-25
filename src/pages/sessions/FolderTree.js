import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { countOf } from '../work/workTexts';
import { chipFromFolder } from './contextChips';
import { endDrag, startDrag, useCurrentDrag, useDropTarget } from './dragDrop';
import { childrenOf, currentRoots, describePath, findDropProblem, shownChildren, TOP_LEVEL } from './libraryModel';
import { Highlighted, InlineName, StateDot } from './LibraryParts';
import { useLibraryPage } from './pageState';
import { DONE, UNSORTED } from './sessionsAddress';
import { describeDay, DONE_TEXTS, firstLineOf } from './sessionsTexts';

const NewFolderNode = ({ parentId, level }) => {
  const { tree, saveNewFolder, stopNewFolder } = useLibraryPage();
  return (
    <li>
      <div className="lib-node lib-node-editing" style={{ '--level': level }}>
        <span className="lib-fold" aria-hidden="true" />
        <InlineName
          label="Name of the new folder. Enter saves it, Escape cancels"
          siblings={childrenOf(tree, parentId)}
          onSave={name => saveNewFolder(parentId, name, 'tree')}
          onCancel={stopNewFolder}
        />
      </div>
    </li>
  );
};

/** "parentPath" is set for a folder of the "Done" group: where it is, shown below its name. */
const TreeNode = ({ node, level, parentPath }) => {
  const page = useLibraryPage();
  const { tree, search, fold, address, renaming, newFolder } = page;
  const { id, folder } = node;
  const children = search ? shownChildren(node).filter(child => search.shownIds.has(child.id)) : shownChildren(node);
  const isAddingHere = newFolder?.place === 'tree' && newFolder.parentId === id;
  const hasChildren = children.length > 0 || isAddingHere;
  const isOpen = Boolean(search) || isAddingHere || fold.isOpen(id);
  const isCurrent = address.folderId === id;
  const isRenaming = renaming?.id === id && renaming.place === 'tree';
  const { isOver, dropProps } = useDropTarget({
    problemOf: drag => findDropProblem(tree, drag, id),
    onDrop: drag => page.dropOn(drag, id),
    onLongHover: () => !fold.isOpen(id) && node.children.length && fold.toggle(id),
  });

  return (
    <li>
      <div
        className={`lib-node ${isCurrent ? 'lib-node-current' : ''} ${isOver ? 'lib-drop' : ''}`}
        style={{ '--level': level }}
        data-item={id}
        data-folder-id={id}
        draggable={!isRenaming}
        onDragStart={event => startDrag(event, { kind: 'folder', id }, folder.name)}
        onDragEnd={endDrag}
        {...dropProps}
      >
        {hasChildren && !search ? (
          <button
            type="button"
            className="lib-fold"
            tabIndex={-1}
            data-item-toggle=""
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Fold' : 'Unfold'} ${folder.name}`}
            title={isOpen ? 'Fold (H)' : 'Unfold (L)'}
            onClick={() => fold.toggle(id)}
          />
        ) : <span className="lib-fold" aria-hidden="true" />}
        {isRenaming ? (
          <InlineName
            label={`New name of the folder ${folder.name}. Enter saves it, Escape cancels`}
            initial={folder.name}
            siblings={childrenOf(tree, node.parentId)}
            ownId={id}
            onSave={name => page.saveRename(node, name)}
            onCancel={page.stopRename}
          />
        ) : (
          <Link
            className="lib-node-name"
            data-item-main=""
            to={address.pathTo(id)}
            aria-current={isCurrent ? 'page' : undefined}
            draggable={false}
            title={[
              parentPath !== undefined && describePath(tree.byId, id),
              node.isDone && `Done since ${describeDay(folder.doneAt)}`,
              firstLineOf(folder.description),
              'Double-click or F2 to rename',
            ].filter(Boolean).join('\n')}
            onClick={page.onFolderLink}
            onDoubleClick={event => {
              event.preventDefault();
              page.startRename(id, 'tree');
            }}
          >
            <Highlighted text={folder.name} words={search?.hitIds.has(id) ? search.words : null} />
          </Link>
        )}
        <span className="lib-count" title={countOf(node.count, 'session')}>{node.count}</span>
        <StateDot node={node} />
        {page.addToPrompt && !isRenaming && (
          <button
            type="button"
            className="work-link lib-node-add"
            title={`Add this folder to ${page.promptName}`}
            onClick={() => page.addToPrompt([chipFromFolder(tree, id)])}
          >
            + Prompt
          </button>
        )}
        {parentPath && !isRenaming && <span className="lib-node-path work-small">in {parentPath}</span>}
      </div>
      {isOpen && hasChildren && (
        <ul>
          {children.map(child => <TreeNode key={child.id} node={child} level={level + 1} />)}
          {isAddingHere && <NewFolderNode parentId={id} level={level + 1} />}
        </ul>
      )}
    </li>
  );
};

const UnsortedNode = () => {
  const page = useLibraryPage();
  const { tree, address } = page;
  const isCurrent = address.folderId === UNSORTED;
  const { isOver, dropProps } = useDropTarget({
    problemOf: drag => findDropProblem(tree, drag, UNSORTED),
    onDrop: drag => page.dropOn(drag, UNSORTED),
  });
  return (
    <li>
      <div className={`lib-node lib-node-unsorted ${isCurrent ? 'lib-node-current' : ''} ${isOver ? 'lib-drop' : ''}`} style={{ '--level': 0 }} data-item={UNSORTED} {...dropProps}>
        <span className="lib-fold" aria-hidden="true" />
        <Link className="lib-node-name" data-item-main="" to={address.pathTo(UNSORTED)} aria-current={isCurrent ? 'page' : undefined} draggable={false} onClick={page.onFolderLink}>
          Not sorted yet
        </Link>
        <span className="lib-count" title={countOf(tree.unsorted.length, 'session')}>{tree.unsorted.length}</span>
        <span className="lib-dot" aria-hidden="true" />
      </div>
    </li>
  );
};

/** The end of the tree: "+ New folder", and the place where a folder goes to the top level. */
const TreeEnd = () => {
  const page = useLibraryPage();
  const { tree, newFolder } = page;
  const drag = useCurrentDrag();
  const { isOver, dropProps } = useDropTarget({
    problemOf: dragged => findDropProblem(tree, dragged, TOP_LEVEL),
    onDrop: dragged => page.dropOn(dragged, TOP_LEVEL),
  });
  const canTakeFolder = drag?.kind === 'folder' && !findDropProblem(tree, drag, TOP_LEVEL);
  return (
    <div className={`lib-tree-end ${isOver ? 'lib-drop' : ''}`} {...dropProps}>
      {canTakeFolder
        ? <span className="work-small">Drop here to move it to the top level</span>
        : !(newFolder?.place === 'tree' && newFolder.parentId === null) && (
          <button type="button" className="work-link" onClick={() => page.startNewFolder(null, 'tree')}>+ New folder</button>
        )}
    </div>
  );
};

/**
 * "Done" at the bottom of the tree: the folders that the user marked as done, the newest first, each with the path
 * where it stays. Folded until opened. A folder dropped on it is marked as done.
 */
const DoneGroup = () => {
  const page = useLibraryPage();
  const { tree, search, fold, address } = page;
  const roots = search ? tree.doneRoots.filter(node => search.shownIds.has(node.id)) : tree.doneRoots;
  const isCurrent = address.folderId === DONE;
  const isOpen = Boolean(search) || fold.isOpen(DONE);
  const { isOver, dropProps } = useDropTarget({
    problemOf: drag => findDropProblem(tree, drag, DONE),
    onDrop: drag => page.dropOn(drag, DONE),
  });
  if (search && !roots.length) return null;
  const node = {
    hasWorking: roots.some(root => root.hasWorking),
    hasWaiting: roots.some(root => root.hasWaiting),
  };
  const parentPathOf = root => describePath(tree.byId, root.parentId);
  return (
    <ul className="lib-tree-list lib-done-group" aria-label="Done folders">
      <li>
        <div
          className={`lib-node lib-node-done-head ${isCurrent ? 'lib-node-current' : ''} ${isOver ? 'lib-drop' : ''}`}
          style={{ '--level': 0 }}
          data-item={DONE}
          {...dropProps}
        >
          {roots.length > 0 && !search ? (
            <button
              type="button"
              className="lib-fold"
              tabIndex={-1}
              data-item-toggle=""
              aria-expanded={isOpen}
              aria-label={`${isOpen ? 'Fold' : 'Unfold'} Done`}
              title={isOpen ? 'Fold (H)' : 'Unfold (L)'}
              onClick={() => fold.toggle(DONE)}
            />
          ) : <span className="lib-fold" aria-hidden="true" />}
          <Link
            className="lib-node-name"
            data-item-main=""
            to={address.pathTo(DONE)}
            aria-current={isCurrent ? 'page' : undefined}
            draggable={false}
            title={DONE_TEXTS.groupTitle}
            onClick={page.onFolderLink}
          >
            ✓ Done
          </Link>
          <span className="lib-count" title={countOf(tree.doneRoots.length, 'done folder')}>{tree.doneRoots.length}</span>
          <StateDot node={node} />
        </div>
        {isOpen && roots.length > 0 && (
          <ul>
            {roots.map(root => <TreeNode key={root.id} node={root} level={1} parentPath={root.parentId ? parentPathOf(root) : ''} />)}
          </ul>
        )}
      </li>
    </ul>
  );
};

/**
 * Scrolls the tree just enough to show the open folder, when another folder opens or it moves in or out of "Done".
 * A background reload does not scroll.
 */
function useCurrentInView(navRef, page) {
  const { tree, address, fold } = page;
  const node = tree.byId.get(address.folderId);
  const place = `${address.folderId}|${Boolean(node?.isInDone)}|${fold.isOpen(DONE)}`;
  useEffect(() => {
    const nav = navRef.current;
    const row = nav?.querySelector('.lib-node-current');
    if (!row) return;
    const navBox = nav.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    if (rowBox.top < navBox.top) nav.scrollTop -= navBox.top - rowBox.top + 8;
    else if (rowBox.bottom > navBox.bottom) nav.scrollTop += rowBox.bottom - navBox.bottom + 8;
  }, [navRef, place]);
}

/** The folders on the left. Only folders: their sessions are in the middle. */
const FolderTree = () => {
  const page = useLibraryPage();
  const { tree, search, newFolder } = page;
  const navRef = useRef(null);
  useCurrentInView(navRef, page);
  const current = currentRoots(tree);
  const roots = search ? current.filter(node => search.shownIds.has(node.id)) : current;
  const isAddingTop = newFolder?.place === 'tree' && newFolder.parentId === null;
  const hasDoneHits = Boolean(search) && tree.doneRoots.some(node => search.shownIds.has(node.id));

  return (
    <nav className="lib-tree" aria-label="Folders" data-part="sessionTree" ref={navRef}>
      <div className="lib-tree-head">
        <h2>{search ? 'Folders with hits' : 'Folders'}</h2>
        <button type="button" className="work-link lib-wide-only" title="Give the sessions more room" onClick={() => page.setIsTreeHidden(true)}>
          Hide
        </button>
        <button type="button" className="work-link lib-narrow-only" onClick={() => page.setIsTreeOut(false)}>Close</button>
      </div>
      <ul className="lib-tree-list">
        {!search && tree.unsorted.length > 0 && <UnsortedNode />}
        {roots.map(node => <TreeNode key={node.id} node={node} level={0} />)}
        {isAddingTop && <NewFolderNode parentId={null} level={0} />}
      </ul>
      {search && roots.length === 0 && !hasDoneHits && <p className="lib-tree-note">No folder has a hit.</p>}
      {!search && tree.roots.length === 0 && !isAddingTop && <p className="lib-tree-note">No folders yet.</p>}
      {!search && <TreeEnd />}
      <DoneGroup />
    </nav>
  );
};

export default FolderTree;
