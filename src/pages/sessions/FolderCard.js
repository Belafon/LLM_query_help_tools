import React, { useLayoutEffect, useRef, useState } from 'react';
import { SENDS_TEXT } from '../work/shortcuts/shortcutTexts';
import SmallMenu from '../work/SmallMenu';
import { chipFromFolder } from './contextChips';
import { childrenOf, doneNodeOf, findWorkFolder } from './libraryModel';
import { InlineName } from './LibraryParts';
import { useLibraryPage } from './pageState';
import ReferenceList from './ReferenceList';
import { openFolderTitle, shortenPath } from './references';
import { changeFolder, deleteFolder } from './sessionsApi';
import { describeDay, DONE_TEXTS } from './sessionsTexts';

const DescriptionForm = ({ node, onDone }) => {
  const page = useLibraryPage();
  const [text, setText] = useState(node.folder.description || '');
  const [isWarned, setIsWarned] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const isChanged = text.trim() !== (node.folder.description || '').trim();

  const save = async () => {
    if (!isChanged) {
      onDone();
      return;
    }
    setIsSaving(true);
    const { ok, error } = await page.runChange(
      () => changeFolder(node.id, { description: text.trim() }),
      `Changed the description of “${node.folder.name}”`,
      { showsOwnError: true },
    );
    if (ok) onDone();
    else {
      setProblem(error.message);
      setIsSaving(false);
    }
  };

  return (
    <form
      className="lib-desc-form"
      onSubmit={event => {
        event.preventDefault();
        if (!isSaving) save();
      }}
    >
      <label htmlFor={`desc-${node.id}`} className="work-sr-only">Why this folder exists</label>
      <textarea
        id={`desc-${node.id}`}
        value={text}
        rows={3}
        autoFocus
        readOnly={isSaving}
        placeholder="Why this folder exists: what is in it, and why it is a separate folder"
        onChange={event => {
          setText(event.target.value);
          setIsWarned(false);
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          // A second Escape throws a changed text away, so that one key press cannot lose it
          if (!isChanged || isWarned) onDone();
          else setIsWarned(true);
        }}
      />
      <div className="lib-desc-form-end">
        <button type="submit" className="work-button work-button-main" aria-disabled={isSaving} {...SENDS_TEXT}>
          {isSaving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="work-button" onClick={onDone}>Cancel</button>
        <span className="work-small" role="status">
          {isWarned ? 'Press Escape again to throw away your changes.' : 'Claude never changes a description that you wrote.'}
        </span>
      </div>
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
    </form>
  );
};

/** Two lines, "More" shows the rest. */
const Description = ({ node }) => {
  const { description, descriptionBy } = node.folder;
  const [isEditing, setIsEditing] = useState(false);
  const [isWhole, setIsWhole] = useState(false);
  const [isLong, setIsLong] = useState(false);
  const textRef = useRef(null);
  const editRef = useRef(null);

  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element || isWhole) return undefined;
    const measure = () => setIsLong(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [description, isWhole, isEditing]);

  const stopEditing = () => {
    setIsEditing(false);
    // The button is back after the form is gone
    setTimeout(() => editRef.current?.focus({ focusVisible: true }));
  };

  if (isEditing) return <DescriptionForm node={node} onDone={stopEditing} />;
  if (!description) {
    return (
      <p className="lib-desc lib-desc-empty">
        <span className="work-muted">No description yet. </span>
        <button type="button" className="work-link" ref={editRef} onClick={() => setIsEditing(true)}>Write why this folder exists</button>
      </p>
    );
  }
  return (
    <div className="lib-desc">
      <p ref={textRef} className={isWhole ? 'lib-desc-text' : 'lib-desc-text lib-clamp'}>{description}</p>
      <div className="lib-desc-end">
        {(isLong || isWhole) && (
          <button type="button" className="work-link" aria-expanded={isWhole} onClick={() => setIsWhole(!isWhole)}>
            {isWhole ? 'Less' : 'More'}
          </button>
        )}
        <button type="button" className="work-link" ref={editRef} onClick={() => setIsEditing(true)}>Edit</button>
        {descriptionBy === 'claude' && <span className="work-small">Written by Claude</span>}
      </div>
    </div>
  );
};

const WorkFolderLine = ({ node }) => {
  const page = useLibraryPage();
  const workFolder = findWorkFolder(page.tree.byId, node.id);
  if (!workFolder) {
    return (
      <p className="lib-work-folder">
        <span className="work-muted">Work folder:</span> <span className="work-small">not known yet. A new session asks for one.</span>
      </p>
    );
  }
  const { path, fromNode, isFromSession } = workFolder;
  const source = isFromSession ? 'where its newest session ran' : fromNode.id === node.id ? 'set here' : `from “${fromNode.folder.name}”`;
  return (
    <p className="lib-work-folder">
      <span className="work-muted">Work folder:</span>{' '}
      <span title={path}>{shortenPath(path)}</span> <span className="work-small">({source})</span>{' '}
      <button type="button" className="work-link" title={openFolderTitle()} onClick={() => page.openOnDisk(path)}>Open</button>
    </p>
  );
};

/** For a done folder, and for a folder inside one: since when, and "Reopen". */
const DoneNote = ({ node }) => {
  const page = useLibraryPage();
  const done = doneNodeOf(page.tree.byId, node.id);
  if (!done) return null;
  const isOwn = done.id === node.id;
  return (
    <p className="lib-done-note" role="note">
      <span className="lib-done-mark" aria-hidden="true">✓</span>{' '}
      {isOwn
        ? <>Done since {describeDay(done.folder.doneAt)}. It stays here, under “Done” on the left.</>
        : <>Inside “{done.folder.name}”, which is done since {describeDay(done.folder.doneAt)}.</>}{' '}
      <button type="button" className="work-link" onClick={() => page.markDone(done, false)}>
        {isOwn ? 'Reopen' : `Reopen “${done.folder.name}”`}
      </button>
    </p>
  );
};

/** The head of a folder: name, description, references, work folder and what can be done with it. */
const FolderCard = ({ node }) => {
  const page = useLibraryPage();
  const { tree, renaming } = page;
  const { id, folder } = node;
  const [isAdding, setIsAdding] = useState(false);
  const isRenaming = renaming?.id === id && renaming.place === 'card';

  const actions = [
    page.addToPrompt && { label: `Add this folder to ${page.promptName}`, run: () => page.addToPrompt([chipFromFolder(tree, id)]) },
    { label: 'Move to…', run: () => page.openMove({ kind: 'folder', id }) },
    {
      label: 'Delete folder',
      run: () => page.runChange(
        () => deleteFolder(id),
        `Deleted “${folder.name}”. Its sessions and folders are now in ${node.parentId ? `“${tree.byId.get(node.parentId)?.folder.name}”` : 'the top level and “Not sorted yet”'}`,
        { after: () => page.address.openFolder(node.parentId) },
      ),
    },
  ].filter(Boolean);

  return (
    <section className="lib-card" aria-labelledby={`card-${id}`} data-folder-id={id}>
      <div className="lib-card-head">
        {isRenaming ? (
          <InlineName
            className="lib-card-name-field"
            label={`New name of the folder ${folder.name}. Enter saves it, Escape cancels`}
            initial={folder.name}
            siblings={childrenOf(tree, node.parentId)}
            ownId={id}
            onSave={name => page.saveRename(node, name)}
            onCancel={page.stopRename}
          />
        ) : (
          <h1 id={`card-${id}`} onDoubleClick={() => page.startRename(id, 'card')}>{folder.name}</h1>
        )}
        {!isRenaming && (
          <button
            type="button"
            className="work-link lib-rename"
            aria-label={`Rename ${folder.name}`}
            title="Rename. Key: F2"
            onClick={() => page.startRename(id, 'card')}
          >
            ✎
          </button>
        )}
        {folder.createdBy === 'claude' && <span className="work-small lib-card-by">Made by Claude</span>}
      </div>
      <DoneNote node={node} />
      <Description key={id} node={node} />
      <ReferenceList node={node} isAdding={isAdding} onCloseAdding={() => setIsAdding(false)} />
      <WorkFolderLine node={node} />
      <div className="lib-card-actions" data-item="card-actions">
        <button type="button" className="work-button work-button-main" onClick={() => page.address.openNewSession(id)}>New session here</button>
        <button type="button" className="work-button" onClick={() => page.startNewFolder(id, 'folder')}>New folder</button>
        {!isAdding && <button type="button" className="work-button" onClick={() => setIsAdding(true)}>+ Reference</button>}
        {!node.isInDone && (
          <button type="button" className="work-button" title={DONE_TEXTS.markTitle} onClick={() => page.markDone(node, true)}>
            ✓ {DONE_TEXTS.markButton}
          </button>
        )}
        <SmallMenu label="More" actions={actions} />
      </div>
    </section>
  );
};

export default FolderCard;
