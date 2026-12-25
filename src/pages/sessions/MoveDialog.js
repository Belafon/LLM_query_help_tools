import React, { useId, useState } from 'react';
import { TextField } from '../work/DialogFields';
import WorkDialog from '../work/WorkDialog';
import { countOf } from '../work/workTexts';
import { describePath, findDropProblem, flattenTree, pathOf, TOP_LEVEL } from './libraryModel';
import { toWords } from './librarySearch';
import { useLibraryPage } from './pageState';
import { UNSORTED } from './sessionsAddress';

const TOP_LEVEL_OPTION = 'top-level';

function listOptions(tree, drag) {
  const first = drag.kind === 'sessions'
    ? { id: UNSORTED, target: UNSORTED, name: 'Not sorted yet', depth: 0, path: 'Not sorted yet', parentPath: '' }
    : { id: TOP_LEVEL_OPTION, target: TOP_LEVEL, name: 'Top level', depth: 0, path: 'Top level', parentPath: '' };
  const folders = flattenTree(tree.roots).map(node => ({
    id: node.id,
    target: node.id,
    name: node.folder.name,
    depth: node.depth,
    isDone: node.isDone,
    path: describePath(tree.byId, node.id),
    parentPath: pathOf(tree.byId, node.id).slice(0, -1).map(parent => parent.folder.name).join(' › '),
  }));
  const folderOf = id => {
    const session = tree.sessionsById.get(id);
    return tree.byId.has(session?.folderId) ? session.folderId : UNSORTED;
  };
  const isHere = target => (drag.kind === 'sessions'
    ? drag.ids.every(id => folderOf(id) === target)
    : (tree.byId.get(drag.id)?.parentId ?? TOP_LEVEL) === target);
  return [first, ...folders].map(option => ({
    ...option,
    problem: findDropProblem(tree, drag, option.target),
    isHere: isHere(option.target),
  }));
}

/**
 * The keyboard twin of drag and drop: a folder picker with a filter. "drag" is { kind: 'sessions', ids } or
 * { kind: 'folder', id }. Typing filters, Enter moves to the chosen or the first fitting folder.
 */
const MoveDialog = ({ drag, onClose }) => {
  const page = useLibraryPage();
  const { tree } = page;
  const [filter, setFilter] = useState('');
  const [choice, setChoice] = useState(null);
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);
  const name = useId();
  const words = toWords(filter);

  const options = listOptions(tree, drag).filter(option => words.every(word => option.path.toLowerCase().includes(word)));
  const allowed = options.filter(option => !option.problem);
  const chosen = allowed.find(option => option.id === choice) || (words.length ? allowed[0] : null);
  const subject = drag.kind === 'sessions'
    ? (drag.ids.length === 1 ? `“${tree.sessionsById.get(drag.ids[0])?.title || 'the session'}”` : countOf(drag.ids.length, 'session'))
    : `the folder “${tree.byId.get(drag.id)?.folder.name}”`;

  const confirm = async () => {
    setProgress('Moving…');
    setFailure(null);
    const { ok, error } = await page.dropOn(drag, chosen.target, { showsOwnError: true });
    if (ok) {
      onClose();
      return;
    }
    setFailure(error);
    setProgress(null);
  };

  return (
    <WorkDialog
      title={`Move ${subject} to…`}
      confirmLabel={chosen ? `Move to ${chosen.name}` : 'Move'}
      isConfirmDisabled={!chosen}
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      <TextField
        isOneLine
        label="Find a folder"
        hint="Type a part of its name or path. Enter moves to the chosen folder, Alt+J goes to the list"
        value={filter}
        onChange={setFilter}
        autoFocus
        spellCheck={false}
      />
      <fieldset className="lib-move-list">
        <legend className="work-sr-only">Folders</legend>
        {options.length === 0 && <p className="work-muted">No folder fits “{filter}”.</p>}
        {options.map(option => (
          <label
            key={option.id}
            className={option.problem ? 'lib-move-disabled' : ''}
            style={{ '--level': words.length ? 0 : option.depth }}
            title={option.problem || option.path}
          >
            <input
              type="radio"
              name={name}
              checked={chosen?.id === option.id}
              disabled={Boolean(option.problem)}
              onChange={() => setChoice(option.id)}
            />
            <span>
              {option.name}
              {words.length > 0 && option.parentPath && <span className="work-small"> in {option.parentPath}</span>}
              {option.isDone && <span className="work-small"> (done)</span>}
              {option.isHere && <span className="work-small"> (here now)</span>}
            </span>
          </label>
        ))}
      </fieldset>
    </WorkDialog>
  );
};

export default MoveDialog;
