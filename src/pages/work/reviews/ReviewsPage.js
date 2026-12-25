import React, { useEffect, useState } from 'react';
import { createSearchParams, Link, useParams, useSearchParams } from 'react-router-dom';
import SessionChat from '../chat/SessionChat';
import { ProblemNote, RefreshButton } from '../LoadStatus';
import { NewMark, NewsContext, useMarkSeen, useSeenNews } from '../news';
import { ChatMarks, findMarkedSession, SessionNewsProvider, useSessionNews } from '../sessionNews';
import { FixedNote, NoteButton } from '../TaskNote';
import { TurnLabel } from '../TaskRow';
import { addSessions, sessionIdsOf } from '../taskSessions';
import useCurrentTime from '../useCurrentTime';
import useOpenChat from '../useOpenChat';
import useWorkData from '../useWorkData';
import { useWork, WorkActions } from '../WorkActions';
import { startAnswerCheck, startExplaining } from '../workApi';
import { countOf, describeAge } from '../workTexts';
import WorkTabs from '../WorkTabs';
import ChangeDetail, { CHECK_ANSWERS_TEXT } from './ChangeDetail';
import '../WorkPage.css';
import '../DesktopPage.css';
import './ReviewsPage.css';

const EXPLAIN_CHECK_MS = 4000;
// The same width as in DesktopPage.css, where three columns stop fitting
const THREE_COLUMNS_WIDTH = 1100;
const PARTS = [['you', 'Your turn'], ['other', 'Waiting for others'], ['done', 'Approved']];

/** The address keeps the change in "task", so the chat works as on the Desktop page. */
const addressOf = (changeKey, session) => ({
  search: createSearchParams({ task: changeKey, ...(session && { session }) }).toString(),
});

const ChangeList = ({ changes, selected, chat }) => {
  const { markOf } = useSessionNews();
  return (
    <aside className="desk-side" data-part="taskList">
      <nav aria-label="Changes of colleagues">
        {PARTS.map(([who, heading]) => {
          const part = changes.filter(change => change.turn.who === who);
          if (!part.length) return null;
          return (
            <section key={who}>
              <h2>{heading} <span className="review-count">{part.length}</span></h2>
              <ul className="desk-list">
                {part.map(change => (
                  <li key={change.key} className="desk-pick-row" data-item={change.key}>
                    <Link
                      className="desk-pick"
                      data-item-main=""
                      to={addressOf(change.key, findMarkedSession(sessionIdsOf(change), markOf) || chat.sessionFor(change))}
                      aria-current={change === selected ? 'true' : undefined}
                    >
                      <span className="desk-pick-title">{change.title} <NewMark item={change} /> <ChatMarks sessionIds={sessionIdsOf(change)} /></span>
                      <FixedNote item={change} />
                      <span className="review-pick-meta">{change.author} · {change.repos.join(', ')}</span>
                      {who !== 'done' && <TurnLabel turn={change.turn} />}
                    </Link>
                    <NoteButton item={change} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </nav>
    </aside>
  );
};

/** Claude writes the short texts. It uses the user's Claude limit, so it runs only after a click. */
const ExplainButton = ({ data, onStarted }) => {
  const { workspace } = useWork();
  const [problem, setProblem] = useState('');
  const { unexplained, explaining } = data;
  if (!unexplained.pullRequests && !unexplained.threads && !explaining.isRunning) return null;
  const what = [
    unexplained.pullRequests && countOf(unexplained.pullRequests, 'PR'),
    unexplained.threads && countOf(unexplained.threads, 'comment'),
  ].filter(Boolean).join(' and ');
  const start = async () => {
    setProblem('');
    try {
      await startExplaining(workspace);
      onStarted();
    } catch (error) {
      setProblem(error.message);
    }
  };
  return (
    <>
      {problem && <span className="work-failure" role="alert">{problem}</span>}
      <button
        type="button"
        className="work-button"
        title={`Claude writes short texts for ${what} and groups the PRs by meaning. It uses your Claude limit.`}
        aria-disabled={explaining.isRunning}
        onClick={() => !explaining.isRunning && start()}
      >
        {explaining.isRunning ? 'Explaining…' : 'Explain'}
      </button>
    </>
  );
};

/** One session checks the answers in all changes. "onStarted" gets it with the first of these changes. */
const CheckAnswersButton = ({ changes, onStarted }) => {
  const { workspace } = useWork();
  const [isStarting, setIsStarting] = useState(false);
  const [problem, setProblem] = useState('');
  const toCheck = changes.filter(change => change.answersToCheck > 0);
  const count = toCheck.reduce((sum, change) => sum + change.answersToCheck, 0);
  if (!count) return null;
  const start = async () => {
    setIsStarting(true);
    setProblem('');
    try {
      const pullRequestIds = toCheck.flatMap(change => change.pullRequests.map(({ id }) => id));
      const title = toCheck.length === 1 ? toCheck[0].title : `${toCheck.length} changes`;
      onStarted(await startAnswerCheck(workspace, pullRequestIds, title), toCheck[0]);
    } catch (error) {
      setProblem(error.message);
    }
    setIsStarting(false);
  };
  return (
    <>
      {problem && <span className="work-failure" role="alert">{problem}</span>}
      <button
        type="button"
        className="work-button"
        title={CHECK_ANSWERS_TEXT}
        aria-disabled={isStarting}
        onClick={() => !isStarting && start()}
      >
        {isStarting ? 'Starting Claude…' : `Check ${countOf(count, 'answer')}`}
      </button>
    </>
  );
};

/** Whether the page has room for the list, the change and the chat. Below it, the chat takes the place of the change. */
function useHasRoomForChat(element) {
  const [hasRoom, setHasRoom] = useState(() => window.innerWidth >= THREE_COLUMNS_WIDTH);
  useEffect(() => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setHasRoom(entry.contentRect.width >= THREE_COLUMNS_WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return hasRoom;
}

/**
 * Finds the change in the address. Its key is the smallest PR id, which changes when that PR is merged or when
 * Explain joins changes, so a change that still has that PR counts too.
 */
function findSelected(changes, requestedKey) {
  const byKey = changes.find(change => change.key === requestedKey);
  if (byKey) return { selected: byKey, isSame: true };
  const id = Number(String(requestedKey || '').replace(/^pr-/, ''));
  const byPullRequest = changes.find(change => change.pullRequests.some(pullRequest => pullRequest.id === id));
  return { selected: byPullRequest || changes[0] || null, isSame: Boolean(byPullRequest) };
}

const ReviewsContent = ({ workspace, data, now, started, addStarted }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [body, setBody] = useState(null);
  const hasRoomForChat = useHasRoomForChat(body);
  const changes = data.changes.map(change => addSessions(change, started));
  const requestedKey = searchParams.get('task');
  const { selected, isSame } = findSelected(changes, requestedKey);
  const openChat = useOpenChat(selected, !isSame && Boolean(requestedKey));
  // In a narrow window, the newest session opens only when the user asks for it, so that the PRs stay visible
  const isOnlyNewest = !openChat.sessionInAddress;
  const chat = { ...openChat, isInOtherWindow: false, ...(!hasRoomForChat && isOnlyNewest && { view: null, openSessionId: undefined }) };
  // The form for a new task session does not belong here. A change without sessions shows no chat.
  const view = ['session', 'unknownSession'].includes(chat.view?.kind) ? chat.view : null;
  useMarkSeen(selected);

  // The address keeps the shown change, because a reload can sort the list anew
  const selectedKey = selected?.key;
  const keptSession = isSame ? openChat.sessionInAddress : null;
  useEffect(() => {
    if (selectedKey && selectedKey !== requestedKey) {
      setSearchParams({ task: selectedKey, ...(keptSession && { session: keptSession }) }, { replace: true });
    }
  }, [selectedKey, requestedKey, keptSession, setSearchParams]);

  if (!selected) return <p className="desk-message">No PR of a colleague waits for your review.</p>;
  return (
    <div className={`desk-body ${view ? 'desk-body-chat' : ''}`} ref={setBody}>
      <ChangeList changes={changes} selected={selected} chat={chat} />
      <div className="desk-detail" key={selected.key}>
        <ChangeDetail change={selected} now={now} chat={chat} onStarted={addStarted} />
      </div>
      {view && (
        <div className="desk-chat" role="region" aria-label="Claude chat" data-part="chat">
          {view.kind === 'session'
            ? <SessionChat workspace={workspace} session={view.session} onClose={chat.hide} />
            : (
              <div className="desk-message">
                <p>This session is not in the list yet. A new one appears within a minute.</p>
                <button type="button" className="work-link" onClick={chat.hide}>Hide this message</button>
              </div>
            )}
        </div>
      )}
    </div>
  );
};

/** PRs of colleagues that the user reviews, grouped into changes. */
const ReviewsPage = () => {
  const { workspace } = useParams();
  const [, setSearchParams] = useSearchParams();
  const { data, failure, isRefreshing, refresh, reload } = useWorkData(workspace, 'reviews');
  const news = useSeenNews(workspace, 'reviews', data?.changes);
  const [started, setStarted] = useState([]);
  const now = useCurrentTime();
  const addStarted = session => setStarted(sessions => [
    { ...session, isJustStarted: true, lastActivityAt: new Date().toISOString() },
    ...sessions.filter(({ id }) => id !== session.id),
  ]);
  // A session for several changes shows with the first one. The backend links it to all of them within a minute.
  const showCheck = ({ sessionId, cwd, title }, change) => {
    addStarted({ id: sessionId, cwd, title, taskKey: change.key, subtask: '' });
    setSearchParams({ task: change.key, session: sessionId });
  };
  const age = data?.loadedAt && describeAge(data.loadedAt, now);
  const isExplaining = Boolean(data?.explaining.isRunning);

  // The texts arrive while Claude writes them
  useEffect(() => {
    if (!isExplaining) return undefined;
    const timer = setInterval(reload, EXPLAIN_CHECK_MS);
    return () => clearInterval(timer);
  }, [isExplaining, reload]);

  return (
    <WorkActions workspace={workspace} reload={reload} className="desk-page reviews-page">
      <WorkTabs workspace={workspace}>
        {data && <CheckAnswersButton changes={data.changes} onStarted={showCheck} />}
        {data && <ExplainButton data={data} onStarted={reload} />}
        {age && <span className="work-muted" title={`Read from DevOps on ${new Date(data.loadedAt).toLocaleString()}`}>Read {age}</span>}
        <RefreshButton isRefreshing={isRefreshing} onRefresh={refresh} />
      </WorkTabs>
      <ProblemNote problem={failure || data?.problem || data?.explaining.problem} />
      {!data && !failure && <p className="desk-message" role="status">Reading the PRs you review from DevOps…</p>}
      {data && (
        <NewsContext.Provider value={news}>
          <SessionNewsProvider workspace={workspace}>
            <ReviewsContent workspace={workspace} data={data} now={now} started={started} addStarted={addStarted} />
          </SessionNewsProvider>
        </NewsContext.Provider>
      )}
    </WorkActions>
  );
};

export default ReviewsPage;
