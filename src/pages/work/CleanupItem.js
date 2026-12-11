import React, { useId } from 'react';
import { asSentence, describeConfirmation, describeItem, describeSize, explainFinding } from './cleanupTexts';

const GROUPS = [
  { kind: 'copy', title: 'Repo copies', note: 'Folders that were made for this task. The repo itself stays.' },
  { kind: 'folder', title: 'Plans and reviews', note: 'Files that Claude wrote while it worked on this task.' },
  { kind: 'branch', title: 'Local branches', note: 'Only the branch on this PC is deleted. A branch on the server stays.' },
];

/** Shows the items under a heading for each kind. "children" draws one item. */
export const ItemGroups = ({ items, children }) => GROUPS.map(({ kind, title, note }) => {
  const ofKind = items.filter(item => item.kind === kind);
  return ofKind.length > 0 && (
    <section key={kind}>
      <h3>{title} ({ofKind.length})</h3>
      <p className="work-small">{note}</p>
      <ul className="cleanup-items">{ofKind.map(children)}</ul>
    </section>
  );
});

export const ItemName = ({ item }) => {
  const { name, place } = describeItem(item);
  return (
    <span className="cleanup-name">
      <strong>{name}</strong> <span className="work-branch">{place}</span>
    </span>
  );
};

const Finding = ({ text }) => <>{asSentence(text)} <span className="work-small">{explainFinding(text)}</span></>;

const FindingList = ({ findings }) => (
  <ul className="cleanup-findings">
    {findings.map(text => <li key={text}><Finding text={text} /></li>)}
  </ul>
);

/** The backend sends the reason first. The other findings would only count if the item could be deleted. */
const BlockedFacts = ({ findings: [reason, ...others] }) => (
  <>
    <p className="cleanup-blocked">Cannot be deleted now: <Finding text={reason || 'The backend gave no reason'} /></p>
    {others.length > 0 && <><p>Also found:</p><FindingList findings={others} /></>}
  </>
);

const OpenFacts = ({ findings, notes }) => (
  <>
    {findings.length > 0
      ? <FindingList findings={findings} />
      : <p className="cleanup-safe">Nothing gets lost, this work is on the server.</p>}
    {notes.length > 0 && <p>{notes.map(asSentence).join(' ')}</p>}
  </>
);

const describeMissingCopies = copies => (
  copies.length === 1
    ? `This copy uses the branch: ${copies[0].path}. Tick the copy too, then you can tick the branch.`
    : `These copies use the branch: ${copies.map(({ path }) => path).join(', ')}. Tick the copies too, then you can tick the branch.`
);

const Confirmation = ({ findings, isConfirmed, onConfirm, describedBy }) => (
  <label className="cleanup-confirm">
    <input
      type="checkbox"
      checked={isConfirmed}
      aria-describedby={describedBy}
      // The browser shows this message next to the tick and does not send the form.
      ref={field => field?.setCustomValidity(isConfirmed ? '' : 'Tick this too, or remove the tick above it.')}
      onChange={event => onConfirm(event.target.checked)}
    />
    <span>{describeConfirmation(findings)}</span>
  </label>
);

/** "missingCopies" are the copies that use this branch and are not ticked. "size" is undefined until it is measured. */
export const CleanupItem = ({ item, size, isTicked, isConfirmed, missingCopies, onTick, onConfirm }) => {
  const factsId = useId();
  const { kind, isBlocked, findings, notes } = item;
  return (
    <li>
      <label className="cleanup-tick">
        <input
          type="checkbox"
          checked={isTicked}
          disabled={isBlocked || missingCopies.length > 0}
          aria-describedby={factsId}
          onChange={event => onTick(event.target.checked)}
        />
        <ItemName item={item} />
      </label>
      {kind !== 'branch' && (
        <span className="cleanup-size work-small">
          {size === undefined ? 'Measuring the size…' : size === null ? 'Size not known' : describeSize(size)}
        </span>
      )}
      <div className="cleanup-facts" id={factsId}>
        {isBlocked ? <BlockedFacts findings={findings} /> : <OpenFacts findings={findings} notes={notes} />}
        {missingCopies.length > 0 && <p>{describeMissingCopies(missingCopies)}</p>}
      </div>
      {isTicked && findings.length > 0 && (
        <Confirmation findings={findings} isConfirmed={isConfirmed} onConfirm={onConfirm} describedBy={factsId} />
      )}
    </li>
  );
};

const RESULTS = {
  deleted: { look: 'cleanup-safe', text: 'Deleted.' },
  skipped: { look: 'cleanup-blocked', text: 'Not deleted.' },
  failed: { look: 'cleanup-blocked', text: 'Something went wrong.' },
  unknown: { look: 'cleanup-blocked', text: 'It is not certain if this was deleted.' },
};

function describeResult({ result, isCurrent, isFinished }) {
  if (result) return RESULTS[result.result] || RESULTS.unknown;
  if (isCurrent) return { look: 'cleanup-current', text: 'Is being checked again and deleted now…' };
  return { look: 'work-muted', text: isFinished ? 'Not deleted, because the clean-up stopped before it.' : 'Waits for its turn.' };
}

export const ResultItem = ({ item, result, ...state }) => {
  const { look, text } = describeResult({ result, ...state });
  return (
    <li>
      <ItemName item={item} />
      <p className={`cleanup-result ${look}`}>{text}{result?.reason && ` ${asSentence(result.reason)}`}</p>
    </li>
  );
};
