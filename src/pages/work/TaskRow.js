import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import ChangeStateDialog from './ChangeStateDialog';
import DesktopStrip from './DesktopStrip';
import PriorityDialog from './PriorityDialog';
import TaskMenu from './TaskMenu';
import { canChangeTask, useWork } from './WorkActions';
import { desktopPath } from './workPaths';
import { describeEffort, describeKey, describeSubtask, findTurn } from './workTexts';

export const ExternalLink = ({ href, title, children }) => (
  href
    ? <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>
);

export const TaskLink = ({ id, url }) => (
  <ExternalLink href={url} title={`Open task ${id} in DevOps`}>#{id}</ExternalLink>
);

export const NamedTitle = ({ repo, title }) => (
  <>
    {repo && <span className="work-repo">{repo}:</span>} {title}
  </>
);

export const StatusLabel = ({ kind, children }) => (
  <span className={`work-turn work-turn-${kind}`}>{children}</span>
);

export const TurnLabel = ({ turn }) => (
  turn?.text ? <StatusLabel kind={turn.who}>{turn.text}</StatusLabel> : null
);

export function describePullRequestState({ isDraft, autoComplete }) {
  if (isDraft) return 'Draft, not published yet';
  return autoComplete ? 'Merges by itself when everything is approved' : '';
}

export const PullRequestRow = ({ pullRequest }) => {
  const state = describePullRequestState(pullRequest);
  return (
    <div className="work-pr">
      <ExternalLink href={pullRequest.url} title={`Open pull request ${pullRequest.id} in DevOps`}>
        PR {pullRequest.id}
      </ExternalLink>
      <div>
        <NamedTitle repo={pullRequest.repo} title={pullRequest.title} />
        {pullRequest.branch && <div className="work-branch">{pullRequest.branch}</div>}
        {state && <div className="work-small">{state}</div>}
      </div>
      <TurnLabel turn={pullRequest.turn} />
    </div>
  );
};

const Brief = ({ text }) => (
  <p>{text || 'Nobody has written an explanation for this task yet.'}</p>
);

/** Tasks that are done together are separate problems, so each one gets its own title and brief. */
const JoinedBriefs = ({ items }) => (
  <>
    <p className="work-muted">These {items.length} tasks are done together:</p>
    {items.map(item => (
      <div key={item.id} className="work-joined">
        <h4><TaskLink id={item.id} url={item.url} /> {item.title || item.devopsTitle}</h4>
        <Brief text={item.brief} />
      </div>
    ))}
  </>
);

export const TaskBrief = ({ task: { items, brief } }) => (
  items.length > 1 ? <JoinedBriefs items={items} /> : <Brief text={brief} />
);

/** One shortened line with what the newest status says. */
export const NowLine = ({ task: { status } }) => {
  if (!status?.now) return null;
  const subtask = describeSubtask(status);
  const line = `Now${subtask && `, ${subtask}`}: ${status.now}`;
  return <span className="work-small work-now" title={line}>{line}</span>;
};

export const canChangePriority = task => task.isPrioritySetByHand !== undefined;

export const PriorityFact = ({ task: { priority, reason, byHand, isPrioritySetByHand = byHand } }) => {
  if (!reason && (priority == null || !isPrioritySetByHand)) return null;
  return (
    <>
      <dt>{priority == null ? 'Why no priority' : `Why priority ${priority}`}</dt>
      <dd>{reason} {priority != null && isPrioritySetByHand && 'You set this priority yourself.'}</dd>
    </>
  );
};

export const ParentFact = ({ parent }) => (
  parent ? (
    <>
      <dt>Parent story</dt>
      <dd><TaskLink id={parent.id} url={parent.url} /> {parent.title}</dd>
    </>
  ) : null
);

const Explanation = ({ task, id }) => {
  const { effort, repos = [], parent, items, pullRequests = [] } = task;
  return (
    <div className="work-explanation" id={id}>
      <TaskBrief task={task} />
      <dl className="work-facts">
        <PriorityFact task={task} />
        {effort && (
          <>
            <dt>Effort</dt>
            <dd>{describeEffort(effort)}</dd>
          </>
        )}
        {repos.length > 0 && (
          <>
            <dt>{repos.length === 1 ? 'Repo' : 'Repos'}</dt>
            <dd>{repos.join(', ')}</dd>
          </>
        )}
        <ParentFact parent={parent} />
        <dt>{items.length === 1 ? 'Title' : 'Titles'} in DevOps</dt>
        <dd>
          {items.map(item => (
            <div key={item.id}>
              <TaskLink id={item.id} url={item.url} /> {item.devopsTitle}{' '}
              <span className="work-muted">(state: {item.state})</span>
            </div>
          ))}
        </dd>
        <dt>Pull requests</dt>
        <dd>
          {pullRequests.length === 0 && 'None yet'}
          {pullRequests.map(pullRequest => (
            <PullRequestRow key={`${pullRequest.repo}-${pullRequest.id}`} pullRequest={pullRequest} />
          ))}
        </dd>
      </dl>
      <TaskMenu task={task} />
    </div>
  );
};

/** Active tasks have a desktop, not started ones only a suggestion. An older backend sends neither. */
const TaskDesktop = ({ task: { key, desktop, suggestedDesktop } }) => {
  const { workspace } = useWork();
  if (desktop) {
    return (
      <Link className="work-desktop" to={desktopPath(workspace, desktop.number, key)} title={desktop.reason}>
        <DesktopStrip number={desktop.number} /> Desktop {desktop.number}
      </Link>
    );
  }
  if (suggestedDesktop && !suggestedDesktop.isOnlyFreest) {
    return (
      <span className="work-desktop work-desktop-suggested" title={suggestedDesktop.reason}>
        <DesktopStrip number={suggestedDesktop.number} /> Desktop {suggestedDesktop.number} suggested
      </span>
    );
  }
  return null;
};

/** Every row has its own number, because a group has several tasks. Only the first one is always visible. */
const PriorityButton = ({ task, isFirstInGroup }) => {
  const { openDialog } = useWork();
  const label = `Change the priority of ${describeKey(task.key)}, now ${task.priority ?? 'none'}`;
  const look = `${isFirstInGroup ? 'work-priority-first' : ''} ${task.priority == null ? 'work-priority-none' : ''}`;
  return (
    <button
      type="button"
      className={`work-priority ${look}`}
      title={label}
      aria-label={label}
      onClick={() => openDialog(PriorityDialog, { task })}
    >
      {task.priority ?? (isFirstInGroup ? 'No priority yet' : 'None')}
    </button>
  );
};

function describePriorityByHand({ isPrioritySetByHand, priority, rankedPriority }) {
  if (!isPrioritySetByHand || priority == null) return '';
  return rankedPriority == null ? 'You set this priority' : `You set this priority, Claude gave it ${rankedPriority}`;
}

const SetActiveButton = ({ task }) => {
  const { openDialog } = useWork();
  return (
    <button
      type="button"
      className="work-button work-set-active"
      title={`Set ${describeKey(task.key)} to Active in DevOps. You are asked first.`}
      aria-label={`Set active: ${describeKey(task.key)}`}
      onClick={() => openDialog(ChangeStateDialog, { shownTask: task, state: 'Active' })}
    >
      Set active
    </button>
  );
};

export const TaskRow = ({ task, showEffort, isNotStarted, isFirstInGroup }) => {
  const [isOpen, setIsOpen] = useState(false);
  const explanationId = useId();
  const canStart = isNotStarted && canChangeTask(task);
  const priorityByHand = describePriorityByHand(task);
  return (
    <div className="work-task" data-item={task.key}>
      {canChangePriority(task) && <PriorityButton task={task} isFirstInGroup={isFirstInGroup} />}
      <div className={`work-row ${canStart ? 'work-row-start' : ''}`}>
        <span className="work-ids">
          {task.items.map(item => <TaskLink key={item.id} id={item.id} url={item.url} />)}
        </span>
        <div>
          <button
            type="button"
            className="work-title"
            data-item-main=""
            aria-expanded={isOpen}
            aria-controls={isOpen ? explanationId : undefined}
            onClick={() => setIsOpen(!isOpen)}
          >
            <NamedTitle repo={task.onlyRepo} title={task.title} />
          </button>
          <NowLine task={task} />
          {priorityByHand && <div className="work-small">{priorityByHand}</div>}
        </div>
        <span className="work-effort">{showEffort && task.effort && `Effort ${task.effort}`}</span>
        <TurnLabel turn={findTurn(task)} />
        <TaskDesktop task={task} />
        {canStart && <SetActiveButton task={task} />}
      </div>
      {isOpen && <Explanation task={task} id={explanationId} />}
    </div>
  );
};
