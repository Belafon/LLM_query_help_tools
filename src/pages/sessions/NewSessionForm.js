import React, { useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ModePicker, { EffortPicker } from '../work/chat/ModePicker';
import { SelectField, TextField } from '../work/DialogFields';
import { SENDS_TEXT } from '../work/shortcuts/shortcutTexts';
import { MODELS } from '../work/StartSession';
import BrowseDialog from './BrowseDialog';
import { READS_FOLDER, toContextBody } from './contextChips';
import ContextStrip from './ContextStrip';
import { findWorkFolder, pathOf, sessionsInSubtree } from './libraryModel';
import { newSessionTarget, useContextText, useLibraryPage, useTabText } from './pageState';
import { samePath, shortenPath } from './references';
import { startLibrarySession } from './sessionsApi';
import { shorten } from './sessionsTexts';

const BROWSE = '\u0000browse';
const MORE_FOLDERS = 8;
// Without a choice here, the backend uses the settings of Claude on this PC
const UNSET = 'Your default';

export const newPromptName = folderId => `sessions.newPrompt.${folderId || 'none'}`;

// randomUUID exists only on https and localhost; the page may also be opened by the name of the PC
const newClientId = () => crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** The folders that the work folder can be: the suggested one, the folders of its references, where its sessions ran. */
function listFolders(tree, node, suggested, chosen) {
  const paths = [suggested, chosen];
  if (node) {
    pathOf(tree.byId, node.id).reverse().forEach(each => {
      (each.folder.references || []).filter(({ kind }) => kind === 'folder').forEach(({ value }) => paths.push(value));
    });
    sessionsInSubtree(node).slice(0, 40).forEach(({ cwd }) => paths.push(cwd));
  }
  const unique = [];
  paths.filter(Boolean).forEach(path => {
    if (!unique.some(other => samePath(other, path))) unique.push(path);
  });
  return unique.slice(0, MORE_FOLDERS + 2);
}

/** The backend says why it suggests the folder; this text is for an older backend without "cwdSourceText". */
function describeSuggestion(tree, folderId, suggested, suggestion) {
  if (suggestion?.cwdSourceText) return suggestion.cwdSourceText;
  if (!suggested) return 'No work folder is known for this folder yet. Choose one.';
  const local = folderId && findWorkFolder(tree.byId, folderId);
  if (local && samePath(local.path, suggested)) {
    if (local.isFromSession) return 'Where the newest session of this folder ran.';
    return local.fromNode.id === folderId ? 'The work folder of this folder.' : `The work folder of “${local.fromNode.folder.name}”.`;
  }
  return '';
}

/**
 * The answer that tells which work folder the backend suggests. An answer for a folder that the user chose may name
 * that folder, so the last answer without a choice is kept.
 */
function useSuggestion(context) {
  const [kept, setKept] = useState(null);
  const isSuggestion = Boolean(context.answer) && !context.answerBody?.cwd;
  if (isSuggestion && kept !== context.answer) setKept(context.answer);
  return isSuggestion ? context.answer : kept || context.answer;
}

const WorkFolderField = ({ tree, node, folderId, target, choice, context, suggestion }) => {
  const page = useLibraryPage();
  const id = useId();
  const suggested = suggestion?.cwd || null;
  const cwd = choice.cwd || suggested;
  const folders = listFolders(tree, node, suggested, choice.cwd);
  const setCwd = path => page.choices.setCwd(target, path && suggested && samePath(path, suggested) ? null : path);
  const browse = () => page.openDialog(BrowseDialog, {
    title: 'Choose the work folder of the new session',
    startPath: cwd || '',
    onChoose: ({ path }) => setCwd(path),
  });

  return (
    <div className="work-field" data-item="cwd">
      <label htmlFor={id}>Work folder</label>
      <div className="lib-cwd-row">
        <select
          id={id}
          value={cwd || ''}
          onChange={event => (event.target.value === BROWSE ? browse() : setCwd(event.target.value))}
        >
          {!cwd && <option value="">{context.isPreparing ? 'Looking for the work folder…' : 'Choose a folder'}</option>}
          {folders.map(path => <option key={path} value={path}>{path}</option>)}
          <option value={BROWSE}>Another folder…</option>
        </select>
        <button type="button" className="work-button" onClick={browse}>Browse…</button>
      </div>
      <span className="work-small">
        {choice.cwd ? (
          <>
            You chose it.{' '}
            {suggested && <button type="button" className="work-link" onClick={() => setCwd(null)}>Use the suggested folder</button>}
          </>
        ) : describeSuggestion(tree, folderId, suggested, suggestion)}
      </span>
    </div>
  );
};

const Paths = ({ paths }) => paths.map((path, index) => (
  <React.Fragment key={path}>
    {index > 0 && ', '}
    <span className="lib-path" title={path}>{shortenPath(path)}</span>
  </React.Fragment>
));

/** One key for a list of folders, to see whether the folders changed. */
const keyOfGrants = grants => grants.map(({ path, isWorkFolder }) => `${isWorkFolder ? 'work:' : ''}${path}`).join('\n');

/**
 * The folders that the runner does not allow yet ("grants"): Start allows them after a yes here. Folders that can
 * never be allowed ("refused") keep Start disabled. Full paths, because the user agrees to exactly these.
 */
const FolderPermission = ({ grants, refused, isAllowed, onAllow, folderName }) => {
  const checkboxId = useId();
  return (
    <>
      {refused.length > 0 && (
        <div className="chat-note chat-note-bad lib-permission" data-item="refused">
          <p>Claude may never work in these folders:</p>
          <ul>
            {refused.map(({ path, reason }) => <li key={path}><span className="lib-path">{path}</span>: {reason}</li>)}
          </ul>
          <p>Choose another work folder, or remove them from what Claude gets.</p>
        </div>
      )}
      {grants.length > 0 && (
        <div className="chat-note lib-permission lib-permission-ask" data-item="grants">
          <p>
            Claude may not work in these folders yet:{' '}
            {grants.map(({ path, isWorkFolder }, index) => (
              <React.Fragment key={path}>
                {index > 0 && ', '}
                <span className="lib-path">{path}</span>{isWorkFolder && ' (work folder)'}
              </React.Fragment>
            ))}
            . Starting allows them for new sessions in {folderName || 'this folder'} and its subfolders, until you remove them
            from the folder.
          </p>
          <label htmlFor={checkboxId} className="lib-permission-check">
            <input id={checkboxId} type="checkbox" checked={isAllowed} onChange={event => onAllow(event.target.checked)} />
            Allow Claude in these folders
          </label>
        </div>
      )}
    </>
  );
};

/** The yes for exactly these folders: other folders need a new one. */
function useFolderPermission(grants) {
  const grantsKey = keyOfGrants(grants);
  const [allowedKey, setAllowedKey] = useState(null);
  if (allowedKey !== null && allowedKey !== grantsKey) setAllowedKey(null);
  return [grants.length > 0 && allowedKey === grantsKey, isAllowed => setAllowedKey(isAllowed ? grantsKey : null)];
}

/**
 * The form for a new session in a folder of the library: work folder, what Claude gets, prompt and settings.
 * "folderId" can be null: the session is then not placed in a folder.
 */
const NewSessionForm = ({ folderId: wantedFolderId }) => {
  const page = useLibraryPage();
  const { tree, address } = page;
  const node = wantedFolderId ? tree.byId.get(wantedFolderId) : null;
  const folderId = node ? node.id : null;
  const target = newSessionTarget(folderId);
  const { choice, base } = page.promptChips(target);
  // The backend leaves the chosen work folder out of the folders that Claude may also read
  const body = { ...toContextBody(folderId, choice, base), ...(choice.cwd && { cwd: choice.cwd }) };
  const context = useContextText(body);
  const suggestion = useSuggestion(context);
  const [prompt, setPrompt] = useTabText(newPromptName(folderId));
  const [mode, setMode] = useState(null);
  const [model, setModel] = useState(MODELS[0].value);
  const [effort, setEffort] = useState(null);
  const [isStarting, setIsStarting] = useState(false);
  const [failure, setFailure] = useState('');
  const lastTry = useRef(null);

  const cwd = choice.cwd || suggestion?.cwd || '';
  // Shown from the last answer also while the next one is prepared; Start waits for the answer to the current folders
  const grants = context.answer?.grants || [];
  const refused = context.answer?.refused || [];
  const readable = (context.answer?.additionalDirectories || []).filter(path => !samePath(path, cwd));
  const [isAllowed, setIsAllowed] = useFolderPermission(grants);
  // Sent only when chosen here: the backend then uses the settings of Claude
  const shownMode = mode || context.answer?.mode || null;
  const shownEffort = effort || null;
  let missing = '';
  if (!prompt.trim()) missing = 'Write a prompt first.';
  else if (!cwd) missing = 'Choose the work folder first.';
  else if (context.problem) missing = 'What Claude gets is not ready. Press “Try again” above.';
  else if (!context.isCurrent) missing = 'Preparing what Claude gets…';
  else if (refused.length) missing = 'Claude may never work in a folder above.';
  else if (grants.length && !isAllowed) missing = 'Allow Claude in these folders first.';
  const canStart = !missing && !isStarting;

  const start = async () => {
    setIsStarting(true);
    setFailure('');
    // The same prompt in the same folder is the same start: the backend starts it only once
    const isRepeat = lastTry.current?.prompt === prompt && lastTry.current.cwd === cwd;
    const clientId = isRepeat ? lastTry.current.clientId : newClientId();
    lastTry.current = { prompt, cwd, clientId };
    try {
      const started = await startLibrarySession({
        ...body,
        prompt,
        cwd,
        additionalDirectories: readable,
        ...(grants.length > 0 && { allowFolders: true }),
        model,
        ...(shownEffort && { effort: shownEffort }),
        ...(shownMode && { mode: shownMode }),
        clientId,
      });
      setPrompt('');
      page.choices.clear(target);
      page.showStarted({ id: started.sessionId, cwd: started.cwd, title: started.title || shorten(prompt.trim(), 80), folderId });
    } catch (error) {
      setFailure(error.message);
      setIsStarting(false);
    }
  };

  const folderName = node ? `“${node.folder.name}”` : null;
  return (
    <section className="chat lib-new">
      <header className="chat-header">
        <div>
          <h2>{folderName ? `New session in ${folderName}` : 'New session, not in a folder'}</h2>
          <p className="work-small">Nothing runs until you press “Start Claude”.</p>
        </div>
        <div className="chat-header-actions">
          {folderId && folderId !== address.folderId && <Link to={address.pathTo(folderId)}>Show its folder</Link>}
          <button type="button" className="work-link" onClick={address.hideChat}>Hide this form</button>
        </div>
      </header>
      <div className="start-fields lib-new-fields" inert={isStarting}>
        <WorkFolderField tree={tree} node={node} folderId={folderId} target={target} choice={choice} context={context} suggestion={suggestion} />
        <ContextStrip
          target={target}
          label="Claude gets"
          emptyText="Only your prompt. Drag sessions or folders here, or use + Add."
          context={context}
          canShowText
          addedFolderNote={READS_FOLDER}
          dialogTitle="Add to what Claude gets"
        />
        {readable.length > 0 && (
          <p className="work-small lib-readable" data-item="readable">Claude may also read: <Paths paths={readable} /></p>
        )}
        <TextField
          label="Prompt for Claude"
          value={prompt}
          onChange={setPrompt}
          placeholder="What should Claude do?"
          spellCheck={false}
        />
      </div>
      <div className="chat-end">
        <div className="lib-permissions" inert={isStarting}>
          <FolderPermission grants={grants} refused={refused} isAllowed={isAllowed} onAllow={setIsAllowed} folderName={folderName} />
        </div>
        <div role="alert">{failure && <p className="chat-note chat-note-bad">{failure}</p>}</div>
        <div className="start-end">
          <div className="start-settings" inert={isStarting}>
            <ModePicker mode={shownMode} unsetText={UNSET} onChange={setMode} />
            <SelectField label="Model" options={MODELS} value={model} onChange={setModel} />
            <EffortPicker effort={shownEffort} unsetText={UNSET} onChange={setEffort} />
          </div>
          {missing && !isStarting && <span className="work-small">{missing}</span>}
          <button
            type="button"
            className="work-button chat-main-button"
            aria-disabled={!canStart}
            onClick={() => canStart && start()}
            {...SENDS_TEXT}
          >
            {isStarting ? 'Starting Claude…' : 'Start Claude'}
          </button>
        </div>
      </div>
    </section>
  );
};

export default NewSessionForm;
