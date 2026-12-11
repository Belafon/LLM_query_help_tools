import React, { useId, useState } from 'react';
import DesktopStrip from './DesktopStrip';
import { SessionList } from './SessionRow';
import SplitDialog from './SplitDialog';
import StatusBox from './StatusBox';
import TaskMenu from './TaskMenu';
import {
  ExternalLink, NamedTitle, ParentFact, PriorityFact, TaskBrief, TaskLink, TurnLabel, describePullRequestState,
} from './TaskRow';
import useFocusAfterChat from './useFocusAfterChat';
import { canChangeTask, useWork } from './WorkActions';
import { describeKey, describeStates, findTurn, isTurnInStatus } from './workTexts';

const NO_BRANCH_YET = { who: 'none', text: 'No branch yet' };

/** The backend says for every repo row whose turn it is, but not for a subtask. */
function findRepoTurn(repoRows) {
  const turns = repoRows.map(row => row.turn).filter(turn => turn?.text);
  return turns.find(({ who }) => who === 'you') || turns.find(({ who }) => who === 'other') || turns[0]
    || NO_BRANCH_YET;
}

const lowerFirst = text => text.charAt(0).toLowerCase() + text.slice(1);

const CopyOnDisk = ({ copy }) => (
  copy ? (
    <div className="work-small">
      Copy in {copy.path}: <span className={copy.isClean ? '' : 'desk-unsaved'}>{lowerFirst(copy.state)}</span>
    </div>
  ) : <div className="work-small">No separate repo copy on this PC</div>
);

const RepoRow = ({ row: { repo, branch, pullRequest, turn, copy } }) => {
  const pullRequestState = pullRequest && describePullRequestState(pullRequest);
  return (
    <li className="desk-repo">
      <span className="work-repo">{repo}</span>
      <div>
        {branch && <div className="desk-branch">{branch}</div>}
        <CopyOnDisk copy={copy} />
        {pullRequestState && <div className="work-small">{pullRequestState}</div>}
      </div>
      <div className="desk-repo-end">
        {pullRequest && (
          <ExternalLink href={pullRequest.url} title={`Open pull request ${pullRequest.id} in DevOps: ${pullRequest.title}`}>
            PR {pullRequest.id}
          </ExternalLink>
        )}
        <TurnLabel turn={turn} />
      </div>
    </li>
  );
};

const RepoList = ({ rows }) => (
  <ul className="desk-list">
    {rows.map(row => <RepoRow key={`${row.repo} ${row.branch} ${row.copy?.path}`} row={row} />)}
  </ul>
);

const Section = ({ title, action, part, children }) => (
  <section className="desk-section" data-part={part}>
    <div className="desk-section-head">
      <h2>{title}</h2>
      {action}
    </div>
    {children}
  </section>
);

/** "sessionProps" is what every session row needs besides its session. */
const Subtask = ({ subtask, number, taskKey, sessionProps }) => {
  const { title, brief, onlyRepo, repoRows = [], sessions = [], olderSessionCount } = subtask;
  const turn = findTurn({ ...subtask, turn: findRepoTurn(repoRows) });
  const [isOpen, setIsOpen] = useState(
    turn.who === 'you' || sessions.some(({ id }) => id === sessionProps.chat.openSessionId),
  );
  const contentId = useId();
  return (
    <li className="desk-subtask">
      <h3>
        <button
          type="button"
          className="desk-subtask-head"
          aria-expanded={isOpen}
          aria-controls={isOpen ? contentId : undefined}
          onClick={() => setIsOpen(!isOpen)}
        >
          <span className="work-muted">{number}</span>
          <span className="desk-subtask-title"><NamedTitle repo={onlyRepo} title={title} /></span>
          <TurnLabel turn={turn} />
        </button>
      </h3>
      {brief && <p className="desk-subtask-brief work-small">{brief}</p>}
      {isOpen && (
        <div id={contentId} className="desk-subtask-content">
          <StatusBox
            owner={subtask}
            taskKey={taskKey}
            subtaskId={subtask.id}
            subject={`subtask ${number} of ${describeKey(taskKey)}`}
            now={sessionProps.now}
          />
          <h4>Repos of this subtask</h4>
          {repoRows.length > 0
            ? <RepoList rows={repoRows} />
            : <p className="desk-note">No branch, pull request or repo copy yet.</p>}
          {sessions.length > 0 && (
            <>
              <h4>Claude sessions only for this subtask</h4>
              <SessionList sessions={sessions} olderSessionCount={olderSessionCount} {...sessionProps} />
            </>
          )}
        </div>
      )}
    </li>
  );
};

const Subtasks = ({ task, sessionProps }) => {
  const { openDialog } = useWork();
  const { key, split, notSplitReason } = task;
  // An older backend does not send the saved links, and then saving the subtasks would delete them.
  const canSplit = canChangeTask(task) && (split?.subtasks || []).every(subtask => subtask.savedBranches);
  const editButton = canSplit && (
    <button type="button" className="work-link" onClick={() => openDialog(SplitDialog, { task })}>
      {split ? 'Change the subtasks' : 'Split into subtasks'}
    </button>
  );

  if (!split) {
    return (
      <Section title="Subtasks" action={editButton}>
        <p className="desk-note">
          {notSplitReason ? `Not split. ${notSplitReason}` : 'This task is not split into subtasks.'}
        </p>
      </Section>
    );
  }
  return (
    <Section title={`Subtasks (${split.subtasks.length})`} action={editButton}>
      {split.reason && <p className="desk-note">Why it is split: {split.reason}</p>}
      <ol className="desk-list">
        {split.subtasks.map((subtask, index) => (
          <Subtask key={subtask.id} subtask={subtask} number={index + 1} taskKey={key} sessionProps={sessionProps} />
        ))}
      </ol>
    </Section>
  );
};

export const NewSessionButton = ({ chat }) => {
  const isFormOpen = chat.view?.kind === 'newSession';
  const buttonRef = useFocusAfterChat(isFormOpen || chat.view?.kind === 'offer', !chat.view);
  if (isFormOpen) return null;
  return (
    <button type="button" className="work-link desk-new-session" ref={buttonRef} onClick={() => chat.openNewSession()}>
      New session
    </button>
  );
};

/** "chat" comes from useOpenChat, and "chat.isInOtherWindow" tells that this window does not show it. */
const TaskDetail = ({ task, now, chat }) => {
  const titleId = useId();
  const { desktop, split, repoRows = [], sessions = [], olderSessionCount } = task;
  const canChange = canChangeTask(task);
  const sessionProps = { taskKey: task.key, canUnlink: canChange, desktopNumber: desktop.number, now, chat };
  return (
    <article className="desk-detail-content" aria-labelledby={titleId}>
      <header className="desk-task" data-part="task">
        <div className="desk-meta">
          {task.items.map(item => <TaskLink key={item.id} id={item.id} url={item.url} />)}
          <span><DesktopStrip number={desktop.number} /> Desktop {desktop.number}</span>
          <span>{task.priority == null ? 'No priority yet' : `Priority ${task.priority}`}</span>
          {canChange && <span>State in DevOps: {describeStates(task.items)}</span>}
          {!isTurnInStatus(task) && <TurnLabel turn={task.turn} />}
          <TaskMenu task={task} />
        </div>
        <h1 id={titleId}><NamedTitle repo={task.onlyRepo} title={task.title} /></h1>
        <TaskBrief task={task} />
        <dl className="work-facts">
          <PriorityFact task={task} />
          {desktop.reason && (
            <>
              <dt>Why desktop {desktop.number}</dt>
              <dd>{desktop.reason}</dd>
            </>
          )}
          <ParentFact parent={task.parent} />
        </dl>
      </header>

      <StatusBox
        owner={task}
        taskKey={task.key}
        subject={describeKey(task.key)}
        now={now}
      />

      <div className="desk-columns">
        <div data-part="task">
          <Subtasks task={task} sessionProps={sessionProps} />
          {(!split || repoRows.length > 0) && (
            <Section title={split ? 'Repos outside the subtasks' : 'Repos'}>
              {repoRows.length > 0
                ? <RepoList rows={repoRows} />
                : <p className="desk-note">No branch, pull request or repo copy for this task yet.</p>}
            </Section>
          )}
        </div>
        <Section
          title={split ? 'Claude sessions for the whole task' : 'Claude sessions'}
          action={canChange && <NewSessionButton chat={chat} />}
          part="sessions"
        >
          {sessions.length > 0 ? (
            <SessionList sessions={sessions} olderSessionCount={olderSessionCount} {...sessionProps} />
          ) : <p className="desk-note">No Claude session for {split ? 'the whole task' : 'this task'} yet.</p>}
        </Section>
      </div>
    </article>
  );
};

export default TaskDetail;
