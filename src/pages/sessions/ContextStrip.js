import React, { useId, useState } from 'react';
import { TextField } from '../work/DialogFields';
import WorkDialog from '../work/WorkDialog';
import { describeAge } from '../work/workTexts';
import { FolderBrowser } from './BrowseDialog';
import { chipFromFolder, chipFromPath, chipFromSession, chipFromText, chipsFromDrag, removedBaseChips } from './contextChips';
import { useCurrentDrag, useDropTarget } from './dragDrop';
import { describePath, flattenTree, newestFirst } from './libraryModel';
import { textOfFolder, textOfSession, toWords } from './librarySearch';
import { useLibraryPage } from './pageState';
import { describeGuess, guessReference } from './references';

const HITS_SHOWN = 30;
// The background of its folder, which every new session there gets unless the user removes it
const BASE_NOTE = 'Every new session in this folder gets this, unless you remove it.';
const NEWEST_SHOWN = 8;

function findCandidates(tree, query) {
  const words = toWords(query);
  const matches = text => words.every(word => text.includes(word));
  const sessions = [...tree.sessionsById.values()].sort(newestFirst);
  const folders = flattenTree(tree.roots);
  if (!words.length) return { sessions: sessions.slice(0, NEWEST_SHOWN), folders: tree.roots };
  return {
    sessions: sessions.filter(session => matches(textOfSession(session))).slice(0, HITS_SHOWN),
    folders: folders.filter(node => matches(`${textOfFolder(node.folder)}\n${describePath(tree.byId, node.id).toLowerCase()}`)).slice(0, HITS_SHOWN),
  };
}

const CandidateButton = ({ chip, chips, onAdd, onRemove, children }) => {
  const added = chips.find(other => other.kind === chip.kind && String(other.value) === String(chip.value));
  return (
    <li>
      <button
        type="button"
        className="lib-candidate"
        aria-pressed={Boolean(added)}
        onClick={() => (added ? onRemove(added.key) : onAdd([chip]))}
      >
        <span className="lib-candidate-mark" aria-hidden="true">{added ? '✓' : '+'}</span>
        <span>{children}</span>
      </button>
    </li>
  );
};

/**
 * The keyboard twin of dragging onto the strip: sessions and folders by search, a path from the disk, or a typed
 * task number, PR, branch or link. A click adds or removes at once; the dialog stays open for more.
 * "target" names the strip, see usePromptChoices.
 */
const AddContextDialog = ({ title, target, onClose }) => {
  const page = useLibraryPage();
  const { tree, now } = page;
  const [query, setQuery] = useState('');
  const [typed, setTyped] = useState('');
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [chosenPath, setChosenPath] = useState(null);
  const typedId = useId();
  const { chips } = page.promptChips(target);
  const add = added => page.addChipsTo(target, added);
  const remove = key => page.removeChipFrom(target, key);
  const { sessions, folders } = findCandidates(tree, query);

  const addTyped = () => {
    const chip = chipFromText(typed);
    if (!chip) return;
    add([chip]);
    setTyped('');
  };

  return (
    <WorkDialog title={title} onClose={onClose}>
      <TextField
        isOneLine
        label="Find sessions and folders"
        hint="Title, about line, task number, branch, path"
        value={query}
        onChange={setQuery}
        autoFocus
        spellCheck={false}
      />
      <div className="lib-candidates">
        <h3>{query.trim() ? 'Sessions' : 'Newest sessions'}</h3>
        {sessions.length === 0 && <p className="work-small">No session fits.</p>}
        <ul>
          {sessions.map(session => (
            <CandidateButton key={session.id} chip={chipFromSession(session)} chips={chips} onAdd={add} onRemove={remove}>
              {session.title || 'Session without a title'}
              <span className="work-small"> · {describeAge(session.lastActivityAt, now)}{tree.byId.has(session.folderId) ? ` · ${describePath(tree.byId, session.folderId)}` : ''}</span>
            </CandidateButton>
          ))}
        </ul>
        <h3>{query.trim() ? 'Folders' : 'Top folders'}</h3>
        {folders.length === 0 && <p className="work-small">No folder fits.</p>}
        <ul>
          {folders.map(node => (
            <CandidateButton key={node.id} chip={chipFromFolder(tree, node.id)} chips={chips} onAdd={add} onRemove={remove}>
              {node.folder.name}
              {node.parentId && <span className="work-small"> · in {describePath(tree.byId, node.parentId)}</span>}
            </CandidateButton>
          ))}
        </ul>
      </div>
      <div className="work-field">
        <label htmlFor={typedId}>Or a task number, PR, branch, path or link</label>
        <div className="lib-add-ref-row">
          <input
            id={typedId}
            value={typed}
            spellCheck={false}
            onChange={event => setTyped(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.ctrlKey) return;
              event.preventDefault();
              addTyped();
            }}
          />
          <button type="button" className="work-button" aria-disabled={!typed.trim()} onClick={addTyped}>Add</button>
          <button type="button" className="work-button" aria-expanded={isBrowsing} onClick={() => setIsBrowsing(!isBrowsing)}>Browse…</button>
        </div>
        <span className="work-small" aria-live="polite">{describeGuess(guessReference(typed))}</span>
      </div>
      {isBrowsing && (
        <div className="lib-inline-browser">
          <FolderBrowser withFiles chosen={chosenPath} onChosenChange={setChosenPath} />
          <button
            type="button"
            className="work-button"
            aria-disabled={!chosenPath}
            onClick={() => chosenPath && add([chipFromPath(chosenPath.path, chosenPath.isFolder)])}
          >
            {chosenPath ? `Add ${chosenPath.isFolder ? 'this folder' : 'this file'}` : 'Add'}
          </button>
        </div>
      )}
    </WorkDialog>
  );
};

/** Says whether the text for the chips is ready. Only the chips of an open chat need it before sending. */
const StripState = ({ context, isNeededToSend }) => {
  if (!context) return null;
  if (context.problem) {
    return (
      <span className="lib-strip-state" role="alert">
        <span className="work-failure">{context.problem}</span>{' '}
        <button type="button" className="work-link" onClick={context.tryAgain}>Try again</button>
      </span>
    );
  }
  if (context.isPreparing && isNeededToSend) return <span className="lib-strip-state work-small" role="status">Preparing…</span>;
  return null;
};

/** The tooltip of a chip. "addedFolderNote" says what Claude may do with a folder that the user added here. */
function titleOf(chip, addedFolderNote) {
  if (chip.isBase) return `${chip.title}\n${BASE_NOTE}`;
  return chip.kind === 'folder' && addedFolderNote ? `${chip.title}\n${addedFolderNote}` : chip.title;
}

/**
 * The chips of what Claude gets, above a prompt. Sessions and folders can be dragged onto it, "+ Add" is the keyboard
 * twin. "target" names the strip, see usePromptChoices. "context" is the answer of useContextText; "canShowText"
 * offers the whole text that Claude gets. "isNeededToSend" says that the prompt waits for the text.
 */
const ContextStrip = ({ target, label, emptyText, context, canShowText, isNeededToSend, addedFolderNote, dialogTitle }) => {
  const page = useLibraryPage();
  const drag = useCurrentDrag();
  const [isTextShown, setIsTextShown] = useState(false);
  const textId = useId();
  const { chips, base, choice } = page.promptChips(target);
  const removed = removedBaseChips(base, choice);
  const { isOver, dropProps } = useDropTarget({
    problemOf: dragged => (chipsFromDrag(page.tree, dragged).length ? '' : 'Only sessions and folders can be added.'),
    onDrop: dragged => page.addChipsTo(target, chipsFromDrag(page.tree, dragged)),
    effect: 'copy',
  });
  const text = context?.answer?.text;

  return (
    <div
      className={`lib-strip ${isOver ? 'lib-drop' : ''} ${drag ? 'lib-strip-ready' : ''}`}
      role="group"
      aria-label={label}
      data-item="strip"
      {...dropProps}
    >
      <span className="lib-strip-label">{label}</span>
      <ul className="lib-strip-chips">
        {chips.map(chip => (
          <li key={chip.key} className={`lib-chip ${chip.isBase ? 'lib-chip-base' : ''}`} title={titleOf(chip, addedFolderNote)}>
            <span className="lib-chip-text">{chip.label}</span>
            <button type="button" aria-label={`Remove “${chip.label}”`} title="Remove" onClick={() => page.removeChipFrom(target, chip.key)}>×</button>
          </li>
        ))}
        {removed.length > 0 && (
          <li>
            <button
              type="button"
              className="work-link"
              title={removed.map(chip => chip.label).join('\n')}
              onClick={() => page.choices.putBack(target)}
            >
              Put back what this folder gives ({removed.length})
            </button>
          </li>
        )}
        <li>
          <button
            type="button"
            className="work-link lib-strip-add"
            onClick={() => page.openDialog(AddContextDialog, { title: dialogTitle, target })}
          >
            + Add
          </button>
        </li>
      </ul>
      {chips.length === 0 && <span className="work-small">{drag ? 'Drop it here' : emptyText}</span>}
      <StripState context={context} isNeededToSend={isNeededToSend} />
      {canShowText && text && (
        <button type="button" className="work-link lib-strip-show" aria-expanded={isTextShown} aria-controls={isTextShown ? textId : undefined} onClick={() => setIsTextShown(!isTextShown)}>
          {isTextShown ? 'Hide the text' : 'Show the text Claude gets'}
        </button>
      )}
      {isTextShown && text && <pre id={textId} className="lib-strip-text" tabIndex={0}>{text}</pre>}
    </div>
  );
};

export default ContextStrip;
