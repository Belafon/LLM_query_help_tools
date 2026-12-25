import React, { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { SENDS_TEXT } from '../work/shortcuts/shortcutTexts';
import { desktopPath } from '../work/workPaths';
import BrowseDialog from './BrowseDialog';
import { sessionsInSubtree, suggestReferences } from './libraryModel';
import { useLibraryPage } from './pageState';
import { chipTextOf, describeGuess, describeReference, guessReference, openFolderTitle, samePath } from './references';
import { addReference, changeReference, deleteReference } from './sessionsApi';

// The work folder first, then what is most often clicked
const KIND_ORDER = ['folder', 'task', 'pullRequest', 'branch', 'file', 'url'];
const byKind = (a, b) => (Number(b.isWorkFolder) - Number(a.isWorkFolder)) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);

const CLAUDE_ADDED = {
  folder: 'Claude added this folder while sorting. New sessions get it as text only, until you confirm it.',
  other: 'Claude added this reference while sorting.',
};

/** What a click on a suggestion does, for its tooltip. */
const SUGGESTION_EFFECT = {
  folder: 'Adds it as a reference. New sessions here may then also read this folder.',
  other: 'Adds it as a reference. New sessions here are then told about it.',
};

/** A task of My work: the desktop page of the task of a session in this folder. */
function findTaskPage(node, number) {
  const session = sessionsInSubtree(node).find(({ linkedTask }) => linkedTask?.key?.split('+').includes(String(number)));
  const task = session?.linkedTask;
  return task?.desktop ? desktopPath(task.workspace, task.desktop, task.key) : null;
}

const ReferenceRow = ({ node, reference }) => {
  const page = useLibraryPage();
  const { kindName, text, extra, title, href, isPath } = describeReference(reference, page.devops);
  const name = `${kindName} ${text}`;
  const folderName = `“${node.folder.name}”`;
  const taskPage = reference.kind === 'task' ? findTaskPage(node, reference.value) : null;

  const setWorkFolder = isWorkFolder => page.runChange(
    () => changeReference(node.id, reference.id, { isWorkFolder }),
    isWorkFolder ? `New sessions of ${folderName} start in ${text}` : `New sessions of ${folderName} no longer start in ${text}`,
  );
  const confirm = () => page.runChange(
    () => changeReference(node.id, reference.id, { confirm: true }),
    `New sessions of ${folderName} may read ${text}`,
  );
  const isClaudeFolder = reference.kind === 'folder' && reference.addedBy === 'claude';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(reference.value);
      page.notices.show({ text: `Copied: ${reference.value}` });
    } catch {
      page.notices.show({ text: 'The browser did not allow copying.', isBad: true });
    }
  };

  return (
    <li className="lib-ref" data-item={reference.id}>
      <span className="lib-ref-kind">{kindName}</span>
      <span className="lib-ref-main">
        {href
          ? <a href={href} target="_blank" rel="noreferrer" title={`${title}. Opens in a new tab`}>{text}</a>
          : <span className={reference.kind === 'branch' ? 'lib-ref-text work-branch' : 'lib-ref-text'} title={title}>{text}</span>}
        {extra && <span className="work-small"> {extra}</span>}
        {reference.isWorkFolder && <span className="lib-badge" title="New sessions of this folder and its subfolders start here">Work folder</span>}
        {reference.addedBy === 'claude' && (
          <span className="work-small" title={isClaudeFolder ? CLAUDE_ADDED.folder : CLAUDE_ADDED.other}>
            {' '}added by Claude
          </span>
        )}
      </span>
      <span className="lib-ref-actions">
        {isPath && <button type="button" className="work-link" title={openFolderTitle()} onClick={() => page.openOnDisk(reference.value)}>Open</button>}
        {taskPage && <Link to={taskPage}>Open on My work</Link>}
        {isClaudeFolder && (
          <button type="button" className="work-link" title="Lets new sessions in this folder read it" onClick={confirm}>Confirm</button>
        )}
        {reference.kind === 'folder' && !reference.isWorkFolder && (
          <button type="button" className="work-link" onClick={() => setWorkFolder(true)}>New sessions start here</button>
        )}
        {reference.isWorkFolder && (
          <button type="button" className="work-link" onClick={() => setWorkFolder(false)}>Stop starting here</button>
        )}
        {reference.kind === 'branch' && <button type="button" className="work-link" onClick={copy}>Copy</button>}
        <button
          type="button"
          className="work-link lib-remove"
          aria-label={`Remove the reference ${name}`}
          title="Remove this reference"
          onClick={() => page.runChange(() => deleteReference(node.id, reference.id), `Removed ${name} from ${folderName}`)}
        >
          ×
        </button>
      </span>
    </li>
  );
};

/** Adding a folder that Claude added already confirms it. */
function describeAdded(node, reference) {
  const wasClaudes = (node.folder.references || []).some(other => other.id && other.id === reference.id && other.addedBy === 'claude');
  return wasClaudes
    ? `New sessions of “${node.folder.name}” may read ${chipTextOf(reference)}`
    : `Added ${chipTextOf(reference)} to “${node.folder.name}”`;
}

/** What the sessions of the folder worked on: one click adds it as a reference. */
const Suggestions = ({ node, onAdd, isInForm }) => {
  const suggestions = suggestReferences(node, samePath);
  if (!suggestions.length) return isInForm ? null : <p className="work-small">Nothing found in its sessions that is not a reference already.</p>;
  return (
    <ul className="lib-suggestions" data-item="suggestions" aria-label="Found in its sessions">
      {suggestions.map(suggestion => (
        <li key={`${suggestion.kind}:${suggestion.value}`}>
          <button
            type="button"
            className="lib-suggestion"
            title={`${suggestion.value}\nIn ${suggestion.count} of its sessions.\n${SUGGESTION_EFFECT[suggestion.kind] || SUGGESTION_EFFECT.other}`}
            onClick={() => onAdd({ kind: suggestion.kind, value: suggestion.value })}
          >
            + {chipTextOf(suggestion)}
          </button>
        </li>
      ))}
    </ul>
  );
};

/** One field for every kind of reference, with Browse… and what the sessions of the folder worked on. */
const AddReference = ({ node, onClose }) => {
  const page = useLibraryPage();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef(null);
  const fieldId = useId();
  const guess = guessReference(text);

  useEffect(() => inputRef.current.focus({ focusVisible: true }), []);

  const add = async reference => {
    setIsSaving(true);
    setProblem('');
    const { ok, error } = await page.runChange(
      () => addReference(node.id, reference),
      answer => describeAdded(node, answer?.reference || { kind: reference.kind || guess?.kind, value: reference.value }),
      { showsOwnError: true },
    );
    setIsSaving(false);
    if (!ok) {
      setProblem(error.message);
      return;
    }
    setText('');
    inputRef.current?.focus();
  };
  const browse = () => page.openDialog(BrowseDialog, {
    title: `Choose a folder or file for “${node.folder.name}”`,
    withFiles: true,
    onChoose: ({ path, isFolder }) => add({ kind: isFolder ? 'folder' : 'file', value: path }),
  });

  return (
    <form
      className="lib-add-ref"
      onSubmit={event => {
        event.preventDefault();
        if (text.trim() && !isSaving) add({ value: text.trim() });
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.target.closest('[data-menu]')) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <label htmlFor={fieldId}>Add a reference</label>
      <div className="lib-add-ref-row">
        <input
          id={fieldId}
          ref={inputRef}
          value={text}
          readOnly={isSaving}
          spellCheck={false}
          placeholder="Paste or type a task number, PR link, branch, folder or file path, or a link"
          onChange={event => {
            setText(event.target.value);
            setProblem('');
          }}
        />
        <button type="submit" className="work-button work-button-main" aria-disabled={!text.trim() || isSaving} {...SENDS_TEXT}>
          {isSaving ? 'Adding…' : 'Add'}
        </button>
        <button type="button" className="work-button" onClick={browse}>Browse…</button>
        <button type="button" className="work-link" onClick={onClose}>Close</button>
      </div>
      <p className="work-small" aria-live="polite">{describeGuess(guess)}</p>
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
      <Suggestions node={node} onAdd={add} isInForm />
    </form>
  );
};

/** The references of a folder, the form that adds one, and what was found in its sessions. */
const ReferenceList = ({ node, isAdding, onCloseAdding }) => {
  const page = useLibraryPage();
  const [isFoundShown, setIsFoundShown] = useState(false);
  const references = [...(node.folder.references || [])].sort(byKind);
  const foundId = useId();

  return (
    <div className="lib-refs">
      {references.length > 0 && <ul className="lib-ref-list">{references.map(reference => <ReferenceRow key={reference.id} node={node} reference={reference} />)}</ul>}
      {isAdding ? <AddReference node={node} onClose={onCloseAdding} /> : (
        <div className="lib-found">
          <button
            type="button"
            className="work-link"
            aria-expanded={isFoundShown}
            aria-controls={isFoundShown ? foundId : undefined}
            onClick={() => setIsFoundShown(!isFoundShown)}
          >
            {isFoundShown ? 'Hide what was found in its sessions' : 'Found in its sessions'}
          </button>
          {isFoundShown && (
            <div id={foundId}>
              <Suggestions
                node={node}
                onAdd={reference => page.runChange(
                  () => addReference(node.id, reference),
                  answer => describeAdded(node, answer?.reference || reference),
                )}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ReferenceList;
