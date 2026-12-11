import React, { useEffect, useRef, useState } from 'react';
import { CleanupItem, ItemGroups, ResultItem } from './CleanupItem';
import { asSentence, describeCounts, describeSize } from './cleanupTexts';
import { useCleanupList, useDeletion, useSizes } from './useCleanup';
import { useWork } from './WorkActions';
import WorkDialog from './WorkDialog';
import { countOf, describeKey } from './workTexts';
import './CleanupDialog.css';

const Loading = () => (
  <p className="work-muted">
    Looking for what is left of this task on this PC. This can take 20 seconds, because every copy is compared with the
    server. Nothing is deleted now.
  </p>
);

const NothingToShow = ({ list: { isOffered, reason } }) => (
  isOffered ? (
    <p>No repo copy, no folder with plans and no local branch of this task is left on this PC. Delete other files, for example logs, by hand.</p>
  ) : <p>Nothing of this task can be deleted now. {reason && asSentence(reason)}</p>
);

/** Returns what is ticked. A branch counts only as long as all copies that use it are ticked, too. */
function findSelected(items, wantedIds) {
  const isWanted = ({ id, isBlocked }) => !isBlocked && wantedIds.includes(id);
  const areCopiesWanted = ({ onlyAfter = [] }) => items.filter(({ id }) => onlyAfter.includes(id)).every(isWanted);
  return items.filter(item => isWanted(item) && areCopiesWanted(item));
}

const withOrWithout = (ids, id, isWanted) => (isWanted ? [...ids, id] : ids.filter(other => other !== id));

const rankOf = ({ isBlocked, findings }) => (isBlocked ? 2 : Math.min(findings.length, 1));

function describeSelectedSize(selected, sizes) {
  const withSize = selected.filter(({ kind }) => kind !== 'branch');
  const bytes = withSize.reduce((sum, { id }) => sum + (sizes[id] || 0), 0);
  if (!bytes) return '';
  const isMeasuring = withSize.some(({ id }) => sizes[id] === undefined);
  return ` The ticked items use ${describeSize(bytes)}${isMeasuring ? ' or more, the sizes are still being measured' : ''}.`;
}

const ChoiceList = ({ task, items, selected, sizes, confirmedIds, onTick, onConfirm, onTickAll }) => {
  const selectedIds = selected.map(({ id }) => id);
  const findMissingCopies = ({ onlyAfter = [] }) => (
    items.filter(({ id }) => onlyAfter.includes(id) && !selectedIds.includes(id))
  );
  const sorted = [...items].sort((a, b) => rankOf(a) - rankOf(b));
  const hasSafeItems = items.some(({ isTicked }) => isTicked);
  return (
    <>
      <p>
        The button below deletes the ticked items from this PC for good, not into the recycle bin. Nothing changes on the server.
        {task.otherFiles > 0 && ' Single files with the number of this task, for example logs, are not in this list.'}
      </p>
      <p>
        {selected.length} of {countOf(items.length, 'item is', 'items are')} ticked.{describeSelectedSize(selected, sizes)}{' '}
        {(selected.length > 0 || hasSafeItems) && (
          <button type="button" className="work-link" onClick={() => onTickAll(selected.length === 0)}>
            {selected.length > 0 ? 'Remove all ticks' : 'Tick everything that can be deleted without a loss'}
          </button>
        )}
      </p>
      <ItemGroups items={sorted}>
        {item => (
          <CleanupItem
            key={item.id}
            item={item}
            size={sizes[item.id]}
            isTicked={selectedIds.includes(item.id)}
            isConfirmed={confirmedIds.includes(item.id)}
            missingCopies={findMissingCopies(item)}
            onTick={isTicked => onTick(item.id, isTicked)}
            onConfirm={isConfirmed => onConfirm(item.id, isConfirmed)}
          />
        )}
      </ItemGroups>
    </>
  );
};

function describeEnd({ items, results }) {
  const withResult = wanted => items.filter(({ id }) => wanted.includes(results[id]?.result));
  const deleted = withResult(['deleted']);
  const uncertain = withResult(['failed', 'unknown']);
  const untouched = items.filter(item => !deleted.includes(item) && !uncertain.includes(item));
  return [
    deleted.length > 0 && `Deleted: ${describeCounts(deleted)}.`,
    untouched.length === items.length && 'Nothing was deleted.',
    deleted.length + uncertain.length > 0 && untouched.length > 0 && `Not deleted: ${describeCounts(untouched)}.`,
    uncertain.length > 0 && `Please check: ${describeCounts(uncertain)}.`,
    deleted.length < items.length && 'The reason stands below each item.',
  ].filter(Boolean).join(' ');
}

/** What needs attention stands first at the end. Before that, the order is the one of the deletion. */
const ResultList = ({ run: { items, results, currentId, isFinished }, isStopping, onStop }) => {
  const isDone = ({ id }) => results[id]?.result === 'deleted';
  const sorted = isFinished ? [...items].sort((a, b) => isDone(a) - isDone(b)) : items;
  return (
    <>
      {!isFinished && (
        <p>
          Each item is checked again before it is deleted. That takes a while.{' '}
          <button type="button" className="work-link" aria-disabled={isStopping} onClick={() => !isStopping && onStop()}>
            {isStopping ? 'Stops after the current item' : 'Stop after the current item'}
          </button>
        </p>
      )}
      <ItemGroups items={sorted}>
        {item => (
          <ResultItem
            key={item.id}
            item={item}
            result={results[item.id]}
            isCurrent={item.id === currentId}
            isFinished={isFinished}
          />
        )}
      </ItemGroups>
    </>
  );
};

function describeProgress({ items, results, currentId }) {
  if (!currentId) return 'Waiting until a size is measured…';
  return `Deleting ${Object.keys(results).length + 1} of ${items.length}…`;
}

/**
 * Shows what is left on this PC of a finished task and deletes what the user ticks. "task" is an entry of
 * "finishedWithFiles". The result stays until the user closes the dialog, also when the task is gone from the page.
 */
const CleanupDialog = ({ task, onClose }) => {
  const { workspace } = useWork();
  const taskKey = String(task.id);
  const { list, problem, loadAgain } = useCleanupList(workspace, taskKey);
  const { run, failure, isStopping, start, stop, forget } = useDeletion(workspace, taskKey);
  const { sizes, stopMeasuring } = useSizes(workspace, taskKey, list?.items, Boolean(run));
  // Null means: as the backend proposed it
  const [wantedIds, setWantedIds] = useState(null);
  const [confirmedIds, setConfirmedIds] = useState([]);
  const contentRef = useRef(null);

  const items = list?.items || [];
  const proposedIds = items.filter(({ isTicked }) => isTicked).map(({ id }) => id);
  const wanted = wantedIds || proposedIds;
  const selected = findSelected(items, wanted);
  const isDeleting = Boolean(run) && !run.isFinished;
  const isChoosing = items.length > 0 && !run;

  // The button that was pressed can be gone, and the keyboard continues here.
  useEffect(() => {
    if (document.activeElement === document.body) contentRef.current.focus({ preventScroll: true });
  });

  const checkAgain = () => {
    forget();
    setWantedIds(null);
    setConfirmedIds([]);
    loadAgain();
  };
  const changeAll = isTicked => {
    setWantedIds(isTicked ? null : []);
    setConfirmedIds([]);
  };

  const status = [
    !run && isChoosing && `${countOf(items.length, 'item')} found.`,
    isDeleting && describeProgress(run),
    run?.isFinished && describeEnd(run),
  ].find(Boolean);

  return (
    <WorkDialog
      title={`Clean up after task ${describeKey(taskKey)}`}
      confirmLabel={isChoosing || isDeleting
        ? (selected.length > 0 ? `Delete ${describeCounts(selected)}` : 'Delete (nothing is ticked)')
        : undefined}
      isConfirmDisabled={selected.length === 0}
      onConfirm={() => start(selected, confirmedIds, stopMeasuring)}
      progress={isDeleting ? describeProgress(run) : null}
      failure={failure || (problem && { message: problem })}
      secondAction={(list || problem) && !isDeleting
        ? { label: problem ? 'Try again' : 'Check everything again', run: checkAgain }
        : undefined}
      onClose={() => onClose()}
    >
      <div
        className="cleanup"
        ref={contentRef}
        tabIndex={-1}
        // Enter on a tick box would send the form, and that deletes.
        onKeyDown={event => {
          if (event.key === 'Enter' && event.target.type === 'checkbox') event.preventDefault();
        }}
      >
        <p className="work-dialog-subject">{task.title}</p>
        <div role="status">
          {!list && !problem && <Loading />}
          {list && items.length === 0 && <NothingToShow list={list} />}
          {status && <p className={run?.isFinished ? 'cleanup-end' : 'work-sr-only'}>{status}</p>}
        </div>
        {isChoosing && (
          <ChoiceList
            task={task}
            items={items}
            selected={selected}
            sizes={sizes}
            confirmedIds={confirmedIds}
            onTick={(id, isTicked) => setWantedIds(withOrWithout(wanted, id, isTicked))}
            onConfirm={(id, isConfirmed) => setConfirmedIds(withOrWithout(confirmedIds, id, isConfirmed))}
            onTickAll={changeAll}
          />
        )}
        {run && <ResultList run={run} isStopping={isStopping} onStop={stop} />}
      </div>
    </WorkDialog>
  );
};

export default CleanupDialog;
