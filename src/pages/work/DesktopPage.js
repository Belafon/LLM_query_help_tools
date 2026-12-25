import React, { useEffect, useState } from 'react';
import { createSearchParams, Link, useParams, useSearchParams } from 'react-router-dom';
import ChangeStateDialog from './ChangeStateDialog';
import ChatColumn from './ChatColumn';
import ChatWindow from './ChatWindow';
import { ProblemNote, RefreshButton } from './LoadStatus';
import { NewMark, NewsContext, useMarkSeen, useSeenNews } from './news';
import { ChatMarks, findMarkedSession, SessionNewsProvider, useSessionNews } from './sessionNews';
import TaskDetail from './TaskDetail';
import { FixedNote, NoteButton } from './TaskNote';
import { NamedTitle, NowLine, PullRequestTag, TurnLabel } from './TaskRow';
import { sessionIdsOf } from './taskSessions';
import useCurrentTime from './useCurrentTime';
import useOpenChat from './useOpenChat';
import useSelectionChannel from './useSelectionChannel';
import useStartedSessions from './useStartedSessions';
import useWindowTitle, { describeWindow } from './useWindowTitle';
import useWorkData from './useWorkData';
import { canChangeTask, useWork, WorkActions } from './WorkActions';
import { fetchTask } from './workApi';
import { desktopPath, workPath } from './workPaths';
import { describeAge, describeKey, findTurn } from './workTexts';
import WorkTabs from './WorkTabs';
import './WorkPage.css';
import './DesktopPage.css';

function findTask(tasks, key) {
  return tasks.find(task => task.key === key || task.items.some(item => String(item.id) === key));
}

/** Another task in the same window: only the part of the address after "?" changes. */
const addressWithin = (taskKey, session) => ({
  search: createSearchParams({ task: taskKey, ...(session && { session }) }).toString(),
});

/** A suggestion has only a title and a reason, so the rest of the task is loaded before the dialog opens. */
const StartSuggestionButton = ({ taskKey, suggestedDesktop }) => {
  const { workspace, openDialog, hasOpenDialog } = useWork();
  const [isLoading, setIsLoading] = useState(false);
  const [problem, setProblem] = useState('');

  const openSetActive = async () => {
    setIsLoading(true);
    setProblem('');
    try {
      const task = await fetchTask(workspace, taskKey);
      if (!task) setProblem('This task was changed in the meantime. Press Refresh to see a new suggestion.');
      // The user may type in another dialog by now, and that text must not get lost.
      else if (!hasOpenDialog()) openDialog(ChangeStateDialog, { shownTask: { ...task, suggestedDesktop }, state: 'Active' });
    } catch (error) {
      setProblem(error.message);
    }
    setIsLoading(false);
  };

  return (
    <>
      <button type="button" className="work-button" aria-disabled={isLoading} onClick={() => !isLoading && openSetActive()}>
        Set to Active in DevOps
      </button>
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
    </>
  );
};

const SuggestedNext = ({ desktop: { number, suggestedNext }, canSetActive }) => {
  const { key, title, onlyRepo, reason } = suggestedNext;
  return (
    <section className="desk-next">
      <h2>Suggested next task</h2>
      <div className="work-muted">{describeKey(key)}</div>
      <div className="desk-next-title"><NamedTitle repo={onlyRepo} title={title} /></div>
      {reason && <p className="work-small">{reason}</p>}
      {canSetActive
        ? <StartSuggestionButton taskKey={key} suggestedDesktop={{ number, reason }} />
        : <p className="work-small">To start it, change its state to Active in DevOps.</p>}
    </section>
  );
};

const TaskPicker = ({ desktop, selectedTask, canSetActive, chat }) => {
  const { markOf } = useSessionNews();
  return (
    <aside className="desk-side" data-part="taskList">
      <nav aria-labelledby="desk-active-heading">
        <h2 id="desk-active-heading">Active on desktop {desktop.number}</h2>
        <ul className="desk-list">
          {desktop.tasks.map(task => (
            <li key={task.key} className="desk-pick-row" data-item={task.key}>
              <Link
                className="desk-pick"
                data-item-main=""
                // A marked chat opens with its task, so one click shows what is new
                to={addressWithin(task.key, findMarkedSession(sessionIdsOf(task), markOf) || chat.sessionFor(task))}
                aria-current={task === selectedTask ? 'true' : undefined}
              >
                <span className="desk-pick-head">
                  <span className="work-muted">{describeKey(task.key)}</span>
                  <PullRequestTag task={task} />
                </span>
                <span className="desk-pick-title"><NamedTitle repo={task.onlyRepo} title={task.title} /> <NewMark item={task} /> <ChatMarks sessionIds={sessionIdsOf(task)} /></span>
                <FixedNote item={task} />
                <NowLine task={task} />
                <TurnLabel turn={findTurn(task)} />
              </Link>
              <NoteButton item={task} />
            </li>
          ))}
        </ul>
      </nav>
      {desktop.suggestedNext && <SuggestedNext desktop={desktop} canSetActive={canSetActive} />}
    </aside>
  );
};

const EmptyDesktop = ({ desktop, canSetActive }) => (
  <div className="desk-empty" data-part="task">
    <h1>No task is active on desktop {desktop.number}</h1>
    {desktop.suggestedNext
      ? <SuggestedNext desktop={desktop} canSetActive={canSetActive} />
      : <p className="work-muted">There is no suggestion for the next task either.</p>}
  </div>
);

/** Shown when the address names a task that is not on this desktop. */
const TaskElsewhere = ({ workspace, taskKey, desktops, sessionInAddress }) => {
  const otherDesktop = desktops.find(({ tasks }) => findTask(tasks, taskKey));
  return (
    <p className="desk-elsewhere" role="status" data-part="task">
      {otherDesktop ? (
        <>
          Task {describeKey(taskKey)} is not on this desktop, but on desktop {otherDesktop.number}.{' '}
          <Link to={desktopPath(workspace, otherDesktop.number, taskKey, sessionInAddress)}>Open it on desktop {otherDesktop.number}</Link>
        </>
      ) : (
        <>
          Task {describeKey(taskKey)} is not active on any desktop.{' '}
          <Link to={workPath(workspace)}>See all open tasks in My work</Link>
        </>
      )}
    </p>
  );
};

/** "side" and "isOtherOpen": see useSelectionChannel. A window also shows the part of the other one while that is closed. */
const DesktopContent = ({ workspace, number, side, isOtherOpen, desktops: loadedDesktops, now }) => {
  const { desktops, addStarted } = useStartedSessions(loadedDesktops, now);
  const [searchParams, setSearchParams] = useSearchParams();
  // A joined key typed by hand, "4346+4345", arrives with a space instead of the plus.
  const requestedKey = searchParams.get('task')?.trim().replace(/ +/g, '+');
  const desktop = desktops.find(candidate => candidate.number === number);
  const requestedTask = desktop && requestedKey && findTask(desktop.tasks, requestedKey);
  const selectedTask = requestedTask || desktop?.tasks[0];
  // Only active tasks tell whether the backend can change tasks.
  const canSetActive = desktops.flatMap(({ tasks }) => tasks).every(canChangeTask);
  const keyMissingInAddress = requestedKey ? null : selectedTask?.key;
  const isElsewhere = Boolean(requestedKey && !requestedTask);
  const isInOtherWindow = side === 'main' && isOtherOpen;
  const chat = { ...useOpenChat(selectedTask, isElsewhere), isInOtherWindow };
  useMarkSeen(selectedTask);
  const shownView = isInOtherWindow ? null : chat.view;
  const hasOffer = shownView?.kind === 'offer';

  useEffect(() => {
    // The other window can have set a task in the address already, before this page was shown with it
    const isStillMissing = !new URLSearchParams(window.location.search).has('task');
    if (keyMissingInAddress && isStillMissing) setSearchParams({ task: keyMissingInAddress }, { replace: true });
  }, [keyMissingInAddress, setSearchParams]);

  if (!desktop) {
    return <p className="desk-message">This workspace has no such desktop. Choose one of the desktops above.</p>;
  }
  const taskPicker = selectedTask && (
    <TaskPicker desktop={desktop} selectedTask={selectedTask} canSetActive={canSetActive} chat={chat} />
  );
  if (side === 'side') {
    return (
      <div className="desk-body">
        {!isOtherOpen && taskPicker}
        <ChatWindow task={selectedTask} desktopNumber={number} now={now} chat={chat} onStarted={addStarted} />
      </div>
    );
  }
  return (
    <div className={`desk-body ${hasOffer ? 'desk-body-offer' : ''} ${shownView && !hasOffer ? 'desk-body-chat' : ''}`}>
      {taskPicker}
      <div className="desk-detail" key={`${number} ${selectedTask?.key}`}>
        {isElsewhere && (
          <TaskElsewhere
            workspace={workspace}
            taskKey={requestedKey}
            desktops={desktops}
            sessionInAddress={chat.sessionInAddress}
          />
        )}
        {selectedTask
          ? <TaskDetail task={selectedTask} now={now} chat={chat} onStarted={addStarted} />
          : <EmptyDesktop desktop={desktop} canSetActive={canSetActive} />}
      </div>
      {shownView && <ChatColumn task={selectedTask} chat={chat} onStarted={addStarted} />}
    </div>
  );
};

const WorkspaceDesktop = ({ workspace, number, side }) => {
  const isOtherOpen = useSelectionChannel(workspace, number, side);
  // The title tells the windows script that a task can be sent, so the channel must listen already
  useWindowTitle(describeWindow(number, side));
  const { data, failure, isRefreshing, refresh, reload } = useWorkData(workspace, 'desktops');
  const news = useSeenNews(workspace, 'tasks', data?.desktops.flatMap(desktop => desktop.tasks));
  const now = useCurrentTime();
  const age = data && describeAge(data.fetchedAt, now);
  const activeCounts = data && Object.fromEntries(data.desktops.map(desktop => [desktop.number, desktop.tasks.length]));

  return (
    <WorkActions workspace={workspace} reload={reload} activeCounts={activeCounts} className="desk-page">
      <WorkTabs workspace={workspace} activeCounts={activeCounts}>
        {age && (
          <span className="work-muted" title={`Read from DevOps on ${new Date(data.fetchedAt).toLocaleString()}`}>
            Read from DevOps {age}
          </span>
        )}
        <RefreshButton isRefreshing={isRefreshing} onRefresh={refresh} />
      </WorkTabs>
      <ProblemNote problem={failure || data?.problem} age={age} />
      {!data && !failure && (
        <p className="desk-message" role="status">Reading your tasks from DevOps and your Claude sessions…</p>
      )}
      {data && (
        <NewsContext.Provider value={news}>
          <SessionNewsProvider workspace={workspace}>
            <DesktopContent
              workspace={workspace}
              number={number}
              side={side}
              isOtherOpen={isOtherOpen}
              desktops={data.desktops}
              now={now}
            />
          </SessionNewsProvider>
        </NewsContext.Provider>
      )}
    </WorkActions>
  );
};

const WINDOW_SIDES = ['main', 'side'];

const DesktopPage = () => {
  const { workspace, number, side } = useParams();
  const windowSide = WINDOW_SIDES.includes(side) ? side : undefined;
  return <WorkspaceDesktop key={workspace} workspace={workspace} number={Number(number)} side={windowSide} />;
};

export default DesktopPage;
