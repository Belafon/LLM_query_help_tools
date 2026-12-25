import React, { useId } from 'react';
import { useParams } from 'react-router-dom';
import CleanupDialog from './CleanupDialog';
import { NewsContext, useSeenNews } from './news';
import { ProblemNote, RefreshButton } from './LoadStatus';
import RankTasks from './RankTasks';
import { SessionNewsProvider } from './sessionNews';
import { TaskCheckButton, TaskCheckChat, useCheckChat } from './TaskCheck';
import { FixedNote } from './TaskNote';
import { canChangePriority, NamedTitle, PullRequestRow, TaskLink, TaskRow } from './TaskRow';
import useCurrentTime from './useCurrentTime';
import useStoredFlags from './useStoredFlags';
import useWindowTitle from './useWindowTitle';
import useWorkData from './useWorkData';
import { countOf, describeAge, describeFilesOnDisk } from './workTexts';
import { useWork, WorkActions } from './WorkActions';
import WorkTabs from './WorkTabs';
import './WorkPage.css';

const HIGHEST_FOLDED_PRIORITY = 5;
const LOWEST_STRONG_PRIORITY = 7;

/** Returns null when the backend is older than the desktops and does not say where the tasks are. */
function countActiveByDesktop(tasks = []) {
  if (!tasks.every(task => task.desktop)) return null;
  const counts = {};
  tasks.forEach(({ desktop: { number } }) => { counts[number] = (counts[number] || 0) + 1; });
  return counts;
}

/** The backend sends the tasks already sorted, so the order inside one priority is kept. */
function groupByPriority(tasks) {
  const byPriority = new Map();
  tasks.forEach(task => {
    const priority = task.priority ?? null;
    byPriority.set(priority, [...(byPriority.get(priority) || []), task]);
  });
  return [...byPriority]
    .map(([priority, tierTasks]) => ({ priority, tasks: tierTasks }))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

const TierHeading = ({ priority }) => (
  priority === null
    ? <h3 className="work-tier-unranked">No priority yet</h3>
    : <h3 title={`Priority ${priority}. 10 is the most important, 1 the least.`}><span className="work-sr-only">Priority </span>{priority}</h3>
);

/** The first row shows the number itself when it can be changed. The heading is then only for screen readers. */
const PriorityTier = ({ tier: { priority, tasks }, ...rowProps }) => (
  <div className={`work-tier ${priority >= LOWEST_STRONG_PRIORITY ? '' : 'work-tier-low'}`}>
    {canChangePriority(tasks[0])
      ? <div><h3 className="work-sr-only">{priority === null ? 'No priority yet' : `Priority ${priority}`}</h3></div>
      : <TierHeading priority={priority} />}
    <div>
      {tasks.map((task, index) => (
        <TaskRow key={task.key} task={task} isFirstInGroup={index === 0} {...rowProps} />
      ))}
    </div>
  </div>
);

const FoldButton = ({ isOpen, onToggle, controls, children }) => (
  <button
    type="button"
    className="work-fold"
    aria-expanded={isOpen}
    aria-controls={isOpen ? controls : undefined}
    onClick={onToggle}
  >
    {children}
  </button>
);

const ActiveGroup = ({ tasks }) => (
  <section className="work-group">
    <h2>Active ({tasks.length})</h2>
    {tasks.length === 0 && <p className="work-empty">You have no active task.</p>}
    {groupByPriority(tasks).map(tier => <PriorityTier key={tier.priority} tier={tier} />)}
  </section>
);

const NotStartedGroup = ({ tasks, showLowPriorities, onToggleLowPriorities }) => {
  const foldId = useId();
  const tiers = groupByPriority(tasks);
  const isLow = ({ priority }) => priority !== null && priority <= HIGHEST_FOLDED_PRIORITY;
  const lowTiers = tiers.filter(isLow);
  const lowTaskCount = lowTiers.reduce((count, tier) => count + tier.tasks.length, 0);
  const renderTiers = list => list.map(tier => <PriorityTier key={tier.priority} tier={tier} showEffort isNotStarted />);

  return (
    <section className="work-group">
      <h2>Not started ({tasks.length})</h2>
      {tasks.length === 0 && <p className="work-empty">No task is waiting to be started.</p>}
      {renderTiers(tiers.filter(({ priority }) => priority > HIGHEST_FOLDED_PRIORITY))}
      {lowTiers.length > 0 && (
        <FoldButton isOpen={showLowPriorities} onToggle={onToggleLowPriorities} controls={foldId}>
          {showLowPriorities ? 'Hide' : 'Show'} priorities 5 to 1 ({countOf(lowTaskCount, 'task')})
        </FoldButton>
      )}
      {showLowPriorities && <div id={foldId}>{renderTiers(lowTiers)}</div>}
      {renderTiers(tiers.filter(({ priority }) => priority === null))}
    </section>
  );
};

const CleanUpButton = ({ task }) => {
  const { openDialog } = useWork();
  return (
    <button
      type="button"
      className="work-button work-clean-up"
      title={`Show what is left of #${task.id} on this PC. Nothing is deleted before you choose it.`}
      aria-label={`Clean up: #${task.id}`}
      onClick={() => openDialog(CleanupDialog, { task })}
    >
      Clean up
    </button>
  );
};

const FinishedGroup = ({ tasks }) => (
  <section className="work-group">
    <h2>Finished, but files are still on disk ({tasks.length})</h2>
    {tasks.map(task => (
      <div key={task.id} className="work-row work-row-flat">
        <span className="work-ids"><TaskLink id={task.id} url={task.url} /></span>
        <div>
          <span className="work-finished-title"><NamedTitle repo={task.onlyRepo} title={task.title} /></span>
          {task.note && <div><FixedNote item={task} /></div>}
        </div>
        <span className="work-effort" />
        <span className="work-files">{describeFilesOnDisk(task)}</span>
        <CleanUpButton task={task} />
      </div>
    ))}
  </section>
);

const FoldedGroup = ({ label, items, isOpen, onToggle, children }) => {
  const contentId = useId();
  if (items.length === 0) return null;
  return (
    <section>
      <h2 className="work-fold-heading">
        <FoldButton isOpen={isOpen} onToggle={onToggle} controls={contentId}>{label} ({items.length})</FoldButton>
      </h2>
      {isOpen && <div id={contentId} className="work-fold-content">{items.map(children)}</div>}
    </section>
  );
};

const TaskGroups = ({ groups, storageKey }) => {
  const [openFolds, toggleFold] = useStoredFlags(storageKey);
  const {
    active = [], notStarted = [], finishedWithFiles = [], waiting = [], parked = [], prsWithoutTask = [],
  } = groups;
  const fold = name => ({ isOpen: Boolean(openFolds[name]), onToggle: () => toggleFold(name) });
  const renderTask = task => <TaskRow key={task.key} task={task} showEffort />;

  return (
    <>
      <ActiveGroup tasks={active} />
      <NotStartedGroup
        tasks={notStarted}
        showLowPriorities={Boolean(openFolds.lowPriorities)}
        onToggleLowPriorities={() => toggleFold('lowPriorities')}
      />
      {finishedWithFiles.length > 0 && <FinishedGroup tasks={finishedWithFiles} />}
      <FoldedGroup label="Waiting for someone else" items={waiting} {...fold('waiting')}>{renderTask}</FoldedGroup>
      <FoldedGroup label="Parked" items={parked} {...fold('parked')}>{renderTask}</FoldedGroup>
      <FoldedGroup label="PRs without a task" items={prsWithoutTask} {...fold('prsWithoutTask')}>
        {pullRequest => <PullRequestRow key={`${pullRequest.repo}-${pullRequest.id}`} pullRequest={pullRequest} />}
      </FoldedGroup>
    </>
  );
};

// The tasks that can have news in their PRs
const tasksOf = groups => (groups ? [groups.active, groups.notStarted, groups.waiting, groups.parked].flatMap(tasks => tasks || []) : null);

const WorkspaceWork = ({ workspace }) => {
  const { data, failure, isRefreshing, refresh, reload } = useWorkData(workspace, 'tasks');
  const news = useSeenNews(workspace, 'tasks', tasksOf(data?.groups));
  const now = useCurrentTime();
  const age = data && describeAge(data.fetchedAt, now);
  const activeCounts = data && countActiveByDesktop(data.groups.active);
  const [checkChat, setCheckChat] = useCheckChat(workspace);

  return (
    <WorkActions workspace={workspace} reload={reload} activeCounts={activeCounts} className={checkChat ? 'work-page-split' : ''}>
      <WorkTabs workspace={workspace} activeCounts={activeCounts} />
      <div className="work-split">
        <div className="work-content" data-part="workList">
          <div className="work-list">
            <header className="work-headline">
              <h1>My work</h1>
              {data && (
                <span className="work-muted" title={`Read from DevOps on ${new Date(data.fetchedAt).toLocaleString()}`}>
                  {countOf(data.openTaskCount, 'open task')} in {data.workspace?.name || workspace}, read from DevOps {age}
                </span>
              )}
              <span className="work-headline-end">
                {data?.ranking && <RankTasks toRank={data.ranking.toRank} />}
                {data && !data.ranking && data.withoutPriorityCount > 0 && (
                  <span className="work-muted">
                    {countOf(data.withoutPriorityCount, 'task has', 'tasks have')} no priority yet
                  </span>
                )}
                {data?.groups.active.length > 0 && <TaskCheckButton onOpenChat={setCheckChat} />}
                <RefreshButton isRefreshing={isRefreshing} onRefresh={refresh} />
              </span>
            </header>

            <ProblemNote problem={failure || data?.problem} age={age} />
            {!data && !failure && <p className="work-muted" role="status">Reading your tasks from DevOps…</p>}
            {data && (
              <NewsContext.Provider value={news}>
                <SessionNewsProvider workspace={workspace}>
                  <TaskGroups groups={data.groups} storageKey={`work-page-open-folds:${workspace}`} />
                </SessionNewsProvider>
              </NewsContext.Provider>
            )}
          </div>
        </div>
        {checkChat && <TaskCheckChat session={checkChat} onClose={() => setCheckChat(null)} />}
      </div>
    </WorkActions>
  );
};

const WorkPage = () => {
  const { workspace } = useParams();
  useWindowTitle('My work');
  return <WorkspaceWork key={workspace} workspace={workspace} />;
};

export default WorkPage;
