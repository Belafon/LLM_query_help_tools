import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import ReviewReportPart, { ReviewLine } from '../ReviewReportPart';
import { SessionList } from '../SessionRow';
import { ItemNote } from '../TaskNote';
import { ExternalLink, StatusLabel, TurnLabel } from '../TaskRow';
import ThreadList from '../ThreadList';
import { useWork } from '../WorkActions';
import { startAnswerCheck, startReviewSession } from '../workApi';
import { countOf, describeMoment } from '../workTexts';

/**
 * What a comment thread needs now: { kind, text } for its label. "author" wrote the PR. After the user's approval, the
 * user's own open thread only waits until the author resolves it, for example once a PR it depends on is merged.
 */
function describeThread(thread, author, isApproved) {
  const { decision } = thread;
  if (decision && !decision.sentAt) return { kind: 'you', text: decision.state };
  if (decision) return { kind: 'other', text: 'Decision sent' };
  if (thread.isResolved) return { kind: 'done', text: thread.resolution };
  if (thread.isMine && !thread.isLastMine) return { kind: 'you', text: `${thread.lastBy} answered` };
  if (thread.isMine) return { kind: 'other', text: isApproved ? `${author} resolves it` : `Waiting for ${author}` };
  return { kind: 'other', text: thread.replies ? `${thread.startedBy}, ${countOf(thread.replies, 'reply', 'replies')}` : thread.startedBy };
}

const ThreadState = ({ thread, author, isApproved }) => {
  const { kind, text } = describeThread(thread, author, isApproved);
  const label = <StatusLabel kind={kind}>{text}</StatusLabel>;
  // The report has the decision box for this thread. "OK to resolve" is done in DevOps, which the thread text opens.
  const { decision } = thread;
  if (decision?.report && !decision.sentAt && !decision.isResolveOnly) {
    return <Link to={`/reviews?file=${encodeURIComponent(decision.report)}`} title="Decide in the review report">{label}</Link>;
  }
  return label;
};

/** What to do next with the PR, for example "Give your final vote". The tooltip has the user's vote. */
const NextStep = ({ pullRequest: { turn, vote } }) => {
  // An older backend says only the vote
  if (!turn) return vote ? <span className="review-next work-small">{vote}</span> : null;
  return (
    <span className="review-next">
      <StatusLabel kind={turn.who} title={turn.text === vote ? undefined : `Your vote: ${vote || 'none yet'}`}>{turn.text}</StatusLabel>
    </span>
  );
};

/**
 * Starts a review session for this one PR. Once the user voted or wrote in it, the session looks first at what the
 * author changed since then.
 */
const ReviewButton = ({ pullRequest, starting, onStart }) => {
  const isAgain = Boolean(pullRequest.myVote || pullRequest.myLastCommentAt || pullRequest.review);
  const kind = `review-${pullRequest.id}`;
  const what = isAgain
    ? `the newest code of PR ${pullRequest.id}, first what changed since your last review`
    : `PR ${pullRequest.id}`;
  return (
    <button
      type="button"
      className="work-link review-start"
      title={`A new Claude session reviews ${what}. It checks each finding, posts the real ones as short comments `
        + 'and asks you about the ones it is not sure of. It votes nothing.'}
      aria-disabled={Boolean(starting)}
      onClick={() => onStart(kind, startReviewSession, [pullRequest.id], `PR ${pullRequest.id} in ${pullRequest.repo}: ${pullRequest.text || pullRequest.title}`)}
    >
      {starting === kind ? 'Starting Claude…' : isAgain ? 'Review again' : 'Review'}
    </button>
  );
};

/** "posted 2 comments · 1 finding for you · recommends Approve" */
function describeReview({ posted, needsYou, vote, isCurrent }) {
  return [
    posted ? `posted ${countOf(posted, 'comment')}` : 'posted nothing',
    needsYou.length > 0 && `${countOf(needsYou.length, 'finding')} for you`,
    vote && `recommends ${vote}`,
    !isCurrent && 'the author pushed since then',
  ].filter(Boolean).join(' · ');
}

/** What the last review session of this PR left for the app: its findings for the user open below the line. */
const ClaudeReview = ({ review }) => {
  const hasMore = review.needsYou.length > 0 || Boolean(review.why);
  return (
    <ReviewLine
      label={`Claude's review, ${describeMoment(review.savedAt)}:`}
      summary={describeReview(review)}
      title={hasMore ? 'Show its findings for you and why it recommends this vote' : undefined}
    >
      {hasMore && (
        <>
          {review.needsYou.length > 0 && (
            <>
              <p>Findings for you. Answer them in the chat of its session, under Review sessions:</p>
              <ol className="report-part-questions">
                {review.needsYou.map(({ question, recommendation }) => (
                  <li key={question}>
                    {question}
                    {recommendation && <div className="work-small">Recommendation: {recommendation}</div>}
                  </li>
                ))}
              </ol>
            </>
          )}
          {review.why && <p>Why {review.vote || 'this vote'}: {review.why}</p>}
        </>
      )}
    </ReviewLine>
  );
};

const PullRequestCard = ({ pullRequest, starting, onStart }) => {
  const isApproved = pullRequest.myVote > 0;
  return (
    <section className="review-pr" aria-label={`PR ${pullRequest.id} in ${pullRequest.repo}`}>
      <header className="review-pr-head">
        <span className="work-repo">{pullRequest.repo}</span>
        <ExternalLink href={pullRequest.url} title={`Open PR ${pullRequest.id} in DevOps: ${pullRequest.title}`}>PR {pullRequest.id}</ExternalLink>
        {pullRequest.isDraft && <span className="review-flag">Draft</span>}
        {pullRequest.hasConflicts && <span className="review-flag review-flag-bad">Conflicts</span>}
        <NextStep pullRequest={pullRequest} />
        <ReviewButton pullRequest={pullRequest} starting={starting} onStart={onStart} />
      </header>
      <p className="review-pr-text" title={pullRequest.text ? pullRequest.title : pullRequest.branch}>{pullRequest.text || pullRequest.title}</p>
      {pullRequest.review && <ClaudeReview review={pullRequest.review} />}
      {pullRequest.report && <ReviewReportPart report={pullRequest.report} pullRequestId={pullRequest.id} />}
      <ThreadList
        threads={pullRequest.threads}
        renderState={thread => <ThreadState thread={thread} author={pullRequest.author} isApproved={isApproved} />}
      />
    </section>
  );
};

export const CHECK_ANSWERS_TEXT = 'Claude checks each answer to your comments in the code. It resolves the comments that are really fixed, replies where something is still missing, and leaves you the ones that need your decision.';

/**
 * Starts a review or an answer check session. "onStarted" gets the session, so that the list shows it before the
 * backend does. "starting" names what is starting, for example "review-2966".
 */
function useStartSession(change, chat, onStarted) {
  const { workspace } = useWork();
  const [starting, setStarting] = useState(null);
  const [problem, setProblem] = useState('');
  const start = async (kind, startSession, pullRequestIds, title) => {
    if (starting) return;
    setStarting(kind);
    setProblem('');
    try {
      const { sessionId, cwd, title: sessionTitle } = await startSession(workspace, pullRequestIds, title);
      const session = { id: sessionId, cwd, title: sessionTitle, taskKey: change.key, subtask: '' };
      onStarted(session);
      chat.showStarted(session);
    } catch (error) {
      setProblem(error.message);
    }
    setStarting(null);
  };
  return { starting, problem, start };
}

const ReviewSessions = ({ change, now, chat, starting, problem, onStart }) => (
  <section className="desk-section review-sessions" data-part="sessions">
    <div className="desk-section-head">
      <h2>Review sessions</h2>
      {change.answersToCheck > 0 && (
        <button
          type="button"
          className="work-link"
          title={CHECK_ANSWERS_TEXT}
          aria-disabled={Boolean(starting)}
          onClick={() => onStart('check', startAnswerCheck, change.pullRequests.map(({ id }) => id), change.title)}
        >
          {starting === 'check' ? 'Starting Claude…' : `Check ${countOf(change.answersToCheck, 'answer')}`}
        </button>
      )}
    </div>
    {problem && <p className="work-failure" role="alert">{problem}</p>}
    {change.sessions.length > 0
      ? <SessionList sessions={change.sessions} olderSessionCount={change.olderSessionCount} taskKey={change.key} canUnlink={false} desktopNumber={null} now={now} chat={chat} />
      : <p className="desk-note">None yet. Press Review at a PR to start one.</p>}
  </section>
);

/** One change of colleagues: its PRs with their comment threads, and the review sessions. */
const ChangeDetail = ({ change, now, chat, onStarted }) => {
  const titleId = useId();
  const { starting, problem, start } = useStartSession(change, chat, onStarted);
  return (
    <article className="desk-detail-content review-change" aria-labelledby={titleId}>
      <header className="desk-task">
        <div className="desk-meta">
          <span>{change.author}</span>
          <TurnLabel turn={change.turn} />
        </div>
        <h1 id={titleId}>{change.title}</h1>
        <ItemNote item={change} />
        {change.summary && <p>{change.summary}</p>}
      </header>
      <div className="review-columns">
        <div className="review-prs" data-part="task">
          {change.pullRequests.map(pullRequest => <PullRequestCard key={pullRequest.id} pullRequest={pullRequest} starting={starting} onStart={start} />)}
        </div>
        <ReviewSessions change={change} now={now} chat={chat} starting={starting} problem={problem} onStart={start} />
      </div>
    </article>
  );
};

export default ChangeDetail;
