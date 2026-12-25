import React, { useContext, useState } from 'react';
import { BACKEND_URL } from '../config/backend';
import { decisionKeyOf } from './remarkReview';
import { coldTokensOf } from './work/chat/chatTexts';
import { connectToSession } from './work/chat/runnerConnection';
import useCurrentTime from './work/useCurrentTime';
import { fetchSessionStart, startSession } from './work/workApi';
import { shortTokens } from './work/workTexts';

// What the report page knows: the report's file name, the decisions sent so far, what to do after a new one,
// and how to show the chat of a session: openChat(workspace, { id, cwd, title, tokens, cacheWarmUntil })
export const ReviewDecisionContext = React.createContext({ reportName: '', decisions: [], onSent: () => {}, openChat: () => {} });

const NEW_SESSION = 'new';
// Without a task of the PR, a new session starts on a desktop: "desktop:2"
const DESKTOP_CHOICE = 'desktop:';
const SEND_TIMEOUT_MS = 45 * 1000;
const DRAFT_KEY = 'reviewDecision.draft.';

const formatTime = (value) => new Date(value).toLocaleString();
const formatTokens = (tokens) => tokens.toLocaleString('en-US');

// The same rule as the chat of the Desk page: a large conversation without a warm cache is sent again in full
const coldTokensOfSession = (session) => (
  session && !session.isWorking ? coldTokensOf({ tokens: session.tokens, warmUntil: session.cacheWarmUntil }) : 0
);

function readDraft(thread) {
  try {
    return localStorage.getItem(DRAFT_KEY + thread) || '';
  } catch (e) {
    return '';
  }
}

function saveDraft(thread, text) {
  try {
    if (text) localStorage.setItem(DRAFT_KEY + thread, text);
    else localStorage.removeItem(DRAFT_KEY + thread);
  } catch (e) {}
}

/** A PR of somebody else: its review report is the "others" one, when the report has no role label. */
const isReviewedPr = (info, reportName) => (
  info.role ? info.role === 'you review' : /-others\.md$/.test(reportName)
);

// The reviewer asked for KISS: he knows the code, and long comments read as noise to him
const KEEP_DEVOPS_POSTS_SHORT = 'Anything you post to DevOps is for the author and the reviewer, who know the code: keep it short and simple (KISS, as short as the issue allows, see the my-post-review-comment skill). Write it down first, then re-read it and fix what is not clear or unnecessarily long.';

// What the session does with the decision. Code of a PR that somebody else wrote is never changed.
const TASKS = {
  ownThread: `Carry out the decision. When it is done, reply in the thread how it was solved, and do not resolve the thread. ${KEEP_DEVOPS_POSTS_SHORT} Ask me if the decision is not clear.`,
  reviewedThread: `This PR is somebody else's and I review it: do not change its code and push nothing. Post my decision as a reply in the thread, and do not resolve the thread. ${KEEP_DEVOPS_POSTS_SHORT} Ask me if the decision is not clear.`,
  own: `Carry out the decision, and only what it says. ${KEEP_DEVOPS_POSTS_SHORT} Ask me if the decision is not clear.`,
  reviewed: `This PR is somebody else's and I review it: do not change its code and push nothing. Carry out my decision, and only what it says, for example a new comment on the PR or a new work item. ${KEEP_DEVOPS_POSTS_SHORT} Ask me if the decision is not clear.`,
};

const taskOf = (info, reportName) => (
  TASKS[`${isReviewedPr(info, reportName) ? 'reviewed' : 'own'}${info.thread ? 'Thread' : ''}`]
);

// An older report gives only the link of the thread
const prUrlOf = info => info.prUrl || info.threadUrl.split('?')[0];

/** What the session needs to find the issue: the thread, else the text of the report about it. */
const describeIssue = (info) => [
  `PR ${info.pr}: ${prUrlOf(info)}`,
  info.thread && `Thread ${info.thread}: ${info.threadUrl}`,
  info.question && `${info.isToDo ? 'To-do in the report' : 'Question'}: ${info.question}`,
  info.recommendation && `Recommendation of the review: ${info.recommendation}`,
  info.details && `What the review report says about it:\n${info.details}`,
];

/** The prompt for the session: the decision with everything needed to find the issue again. */
function buildMessage(info, reportName, text) {
  return [
    `My decision on a PR review ${subjectOf(info)}, from the review report ${reportName}.`,
    ...describeIssue(info),
    `My decision: ${text.trim()}`,
    taskOf(info, reportName),
  ].filter(Boolean).join('\n');
}

/** The prompt for an explanation only: nothing is changed and nothing is posted. */
function buildExplainMessage(info, reportName) {
  return [
    `Explain a PR review ${subjectOf(info)} to me, from the review report ${reportName}. I do not know this code.`,
    ...describeIssue(info),
    `Read the ${info.thread ? 'thread' : 'PR'} and the code it is about. Then explain in plain words: what the problem is, one concrete example `
      + '(a record or a request, before and after), what each option means in practice, and what you would choose and why.',
    'Only explain: change no code, push nothing and post nothing in DevOps. My decision comes in a later message.',
  ].filter(Boolean).join('\n');
}

const subjectOf = info => (info.thread ? 'comment' : info.isToDo ? 'to-do' : 'question');

// "thread 21429" or "PR 2966"
const nameOf = info => (info.thread ? `PR ${info.pr}, thread ${info.thread}` : `PR ${info.pr}`);

async function fetchTarget(info) {
  const query = new URLSearchParams({ pr: info.pr, tasks: info.taskIds.join(','), repo: info.repository || '' });
  let response;
  try {
    response = await fetch(`${BACKEND_URL}/api/work/review-target?${query}`, { cache: 'no-store' });
  } catch (e) {
    throw new Error('The backend of this app cannot be reached.');
  }
  const answer = await response.json().catch(() => null);
  if (response.status === 404 && !answer) throw new Error('The running backend is too old for this. Restart the backend, then try again.');
  if (!response.ok || !answer) throw new Error(answer?.error || `The sessions of the task could not be found (error ${response.status}).`);
  return answer;
}

/** Resolves when the runner confirms the prompt. Rejects with an Error whose message can be shown as it is. */
function sendToSession({ sessionId, cwd, text }) {
  return new Promise((resolve, reject) => {
    const clientId = crypto.randomUUID();
    let isSent = false;
    let isDone = false;
    let connection = null;
    const finish = (error) => {
      if (isDone) return;
      isDone = true;
      clearTimeout(timer);
      connection?.end();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error(
      'Claude did not confirm the message within 45 seconds. Look into the chat of the session before you send it again.',
    )), SEND_TIMEOUT_MS);
    const isOurs = (event) => (event.type === 'message' && event.message.id === clientId)
      || (event.type === 'messages' && event.messages.some(({ id }) => id === clientId));

    connection = connectToSession({
      sessionId,
      cwd,
      onConnectionChange: ({ problem }) => { if (problem) finish(new Error(problem)); },
      onEvents: (events) => {
        for (const event of events) {
          if (isOurs(event)) return finish();
          if (event.type === 'error' && (event.clientId === clientId || !isSent)) return finish(new Error(event.message));
          if (event.type === 'promptUnconfirmed' && event.prompt?.clientId === clientId) {
            return finish(new Error('Claude did not take the message. Look into the chat of the session before you send it again.'));
          }
          // The runner sends the conversation once the session is open, and only then takes prompts
          if (event.type === 'messages' && !isSent) {
            isSent = connection.sendPrompt({ clientId, text, images: [], at: new Date().toISOString() });
          }
        }
        return undefined;
      },
    });
  });
}

async function startNewSession(target, text) {
  const start = await fetchSessionStart(target.workspace, target.task.key);
  const choice = start.choices.find(({ id }) => id === 'continue') || start.choices.find(({ isPreselected }) => isPreselected);
  const { sessionId } = await startSession(target.workspace, target.task.key, {
    prompt: `${choice.prompt}\n\n${text}`, desktop: start.desktop, mode: start.mode, clientId: crypto.randomUUID(),
  });
  return { sessionId, cwd: start.folder, desktop: start.desktop };
}

/** A session that belongs to no task, in the folder of one desktop. Returns { sessionId, cwd }. */
async function startSessionOnDesktop(workspace, desktop, info, text, title = `Decision on ${nameOf(info)}`) {
  let response;
  try {
    response = await fetch(`${BACKEND_URL}/api/work/${encodeURIComponent(workspace)}/review-sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ desktop, prompt: text, title, clientId: crypto.randomUUID() }),
    });
  } catch (e) {
    throw new Error('The backend of this app cannot be reached.');
  }
  const answer = await response.json().catch(() => null);
  if (response.status === 404 && !answer) throw new Error('The running backend is too old for this. Restart the backend, then try again.');
  if (!response.ok || !answer?.sessionId) throw new Error(answer?.error || `The session could not be started (error ${response.status}).`);
  return answer;
}

/** The emptiest desktop first, because a new session there gets in the way the least. */
const emptiestDesktop = desktops => [...desktops].sort((a, b) => a.activeTasks - b.activeTasks || a.number - b.number)[0];

const defaultChoiceOf = (answer) => {
  const desktop = !answer.task && answer.desktops?.length ? emptiestDesktop(answer.desktops) : null;
  return answer.sessions[0]?.id || (answer.task ? NEW_SESSION : desktop ? `${DESKTOP_CHOICE}${desktop.number}` : '');
};

const describeDesktop = ({ number, activeTasks }) => (
  `New session on desktop ${number} (${activeTasks === 1 ? '1 active task' : `${activeTasks} active tasks`})`
);

async function saveDecision(decision) {
  const response = await fetch(`${BACKEND_URL}/api/reviews/decisions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok || !answer) throw new Error(answer?.error || 'The decision was sent, but the backend could not save it.');
  return answer.decision;
}

function describeSession(session) {
  const where = session.desktopNumber ? `desktop ${session.desktopNumber}` : session.cwd;
  // A running process can be a terminal or the chat of the Desk page; only a terminal refuses the message
  const state = session.isWorking ? 'working now' : session.isOpen ? 'open now' : '';
  const branch = session.worksOnBranch ? 'made the PR branch' : '';
  const coldTokens = coldTokensOfSession(session);
  const cache = coldTokens ? `cache gone, ${shortTokens(coldTokens)} tokens` : '';
  return [session.title, where, branch, state, cache, formatTime(session.lastActivityAt)].filter(Boolean).join(' · ');
}

function SentDecisions({ decisions, openChat }) {
  return (
    <ul className="decision-sent-list">
      {decisions.map(decision => (
        <li key={decision.sentAt}>
          <span className="decision-sent-mark">✓ Sent</span>
          {' to '}
          <strong>{decision.sessionTitle || 'a new session'}</strong>
          {' · '}
          {formatTime(decision.sentAt)}
          {decision.workspace && decision.cwd && (
            <>
              {' · '}
              <button
                className="decision-link-button decision-inline"
                onClick={() => openChat(decision.workspace, { id: decision.sessionId, cwd: decision.cwd, title: decision.sessionTitle })}
              >
                Open chat
              </button>
            </>
          )}
          <div className="decision-sent-text">{decision.text}</div>
        </li>
      ))}
    </ul>
  );
}

/** A box under a "Needs you" decision: Ondřej writes how to solve it, and it goes to a Claude session of the PR's task. */
export function ReviewDecision({ info }) {
  const { reportName, decisions, onSent, openChat } = useContext(ReviewDecisionContext);
  // A report of an older viewer has no key
  const key = info.key || decisionKeyOf(info);
  // Drafts of thread decisions keep their older names
  const draftName = info.thread || key;
  const sent = decisions.filter(decision => decisionKeyOf(decision) === key);
  const [isFormOpen, setIsFormOpen] = useState(sent.length === 0);
  const [text, setText] = useState(() => readDraft(draftName));
  const [target, setTarget] = useState({ state: 'notLoaded' });
  const [choice, setChoice] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isExplaining, setIsExplaining] = useState(false);
  const [problem, setProblem] = useState('');
  const [copyNote, setCopyNote] = useState('');
  // The cache runs out while the box is open, so the warning below is checked again every minute
  useCurrentTime();

  const message = buildMessage(info, reportName, text);
  const chosenSession = target.state === 'ready' ? target.sessions.find(({ id }) => id === choice) : null;
  const coldTokens = coldTokensOfSession(chosenSession);

  /** Returns { answer, chosen }, or throws. Loads the sessions of the task once. */
  const loadTarget = async () => {
    if (target.state === 'ready') return { answer: target, chosen: choice };
    setTarget({ state: 'loading' });
    try {
      const answer = await fetchTarget(info);
      const chosen = defaultChoiceOf(answer);
      setTarget({ state: 'ready', ...answer });
      setChoice(chosen);
      return { answer, chosen };
    } catch (error) {
      setTarget({ state: 'failed', error: error.message });
      throw error;
    }
  };

  // Always a separate, new session: it only explains, and the decision still goes where the box says
  const explain = async () => {
    if (isExplaining) return;
    setIsExplaining(true);
    setProblem('');
    try {
      const { answer, chosen } = await loadTarget();
      const session = answer.sessions.find(({ id }) => id === chosen);
      const desktop = chosen.startsWith(DESKTOP_CHOICE) ? Number(chosen.slice(DESKTOP_CHOICE.length))
        : answer.task?.desktop || session?.desktopNumber || (answer.desktops?.length ? emptiestDesktop(answer.desktops).number : null);
      if (!answer.workspace || !desktop) throw new Error('No desktop is known where a session could start.');
      const title = `Explain ${nameOf(info)}`;
      const started = await startSessionOnDesktop(answer.workspace, desktop, info, buildExplainMessage(info, reportName), title);
      openChat(answer.workspace, { id: started.sessionId, cwd: started.cwd, title });
    } catch (error) {
      setProblem(error.message);
    } finally {
      setIsExplaining(false);
    }
  };

  const changeText = (value) => {
    setText(value);
    saveDraft(draftName, value);
  };

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopyNote('Copied. Paste it into the session.');
    } catch (e) {
      setCopyNote('The browser did not allow copying.');
    }
  };

  const send = async () => {
    if (!text.trim() || !choice || isSending) return;
    setIsSending(true);
    setProblem('');
    setCopyNote('');
    try {
      const session = target.sessions.find(({ id }) => id === choice);
      const desktop = choice.startsWith(DESKTOP_CHOICE) ? Number(choice.slice(DESKTOP_CHOICE.length)) : null;
      let result;
      if (session) {
        await sendToSession({ sessionId: session.id, cwd: session.cwd, text: message });
        result = { sessionId: session.id, cwd: session.cwd, desktop: session.desktopNumber || target.task.desktop };
      } else if (desktop) {
        result = { ...await startSessionOnDesktop(target.workspace, desktop, info, message), desktop };
      } else {
        result = await startNewSession(target, message);
      }
      const sessionTitle = session ? session.title
        : desktop ? `New session for PR ${info.pr} on desktop ${desktop}` : `New session for #${target.task.key}`;
      // Shows Claude working on the decision right away
      openChat(target.workspace, session || { id: result.sessionId, cwd: result.cwd, title: sessionTitle });
      const saved = await saveDecision({
        thread: info.thread, pr: info.pr, topic: info.topic, threadUrl: info.threadUrl, report: reportName, text: text.trim(),
        sessionId: result.sessionId, sessionTitle, cwd: result.cwd,
        isNewSession: !session, workspace: target.workspace, taskKey: target.task?.key || null, desktop: result.desktop,
      });
      changeText('');
      setIsFormOpen(false);
      onSent(saved);
    } catch (error) {
      setProblem(`${error.message} Open the chat to see the session, or copy the message and paste it into the session yourself.`);
    } finally {
      setIsSending(false);
    }
  };

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && event.ctrlKey) {
      event.preventDefault();
      send();
    }
  };

  const desktops = target.state === 'ready' && !target.task ? target.desktops || [] : [];
  const hasNowhere = target.state === 'ready' && !target.task && desktops.length === 0;

  return (
    <div className="decision-box">
      <div className="decision-head">
        <span className="decision-title">Your decision on {info.thread ? `thread ${info.thread}` : `PR ${info.pr}`}</span>
        <button
          className="decision-link-button decision-explain"
          onClick={explain}
          disabled={isExplaining}
          title="Claude explains the issue in plain words, with an example and what each option means. Nothing is changed or posted."
        >
          {isExplaining ? 'Asking Claude…' : 'Explain it better'}
        </button>
      </div>
      {sent.length > 0 && <SentDecisions decisions={sent} openChat={openChat} />}
      {!isFormOpen && (
        <button className="decision-link-button" onClick={() => setIsFormOpen(true)}>Send another message</button>
      )}
      {isFormOpen && (
        <>
          <textarea
            className="decision-text"
            value={text}
            onChange={e => changeText(e.target.value)}
            onFocus={() => loadTarget().catch(() => {})}
            onKeyDown={onKeyDown}
            placeholder="How should it be solved? For example: Option B, and tell Lukáš that 2950 removes it."
            rows={3}
          />
          <div className="decision-controls">
            <label className="decision-target">
              Send to
              {target.state === 'notLoaded' && <span className="decision-hint"> the session of the task (found when you start typing)</span>}
              {target.state === 'loading' && <span className="decision-hint"> … finding the sessions of the task</span>}
              {target.state === 'failed' && <span className="decision-problem"> {target.error}</span>}
              {hasNowhere && <span className="decision-problem"> The work pages have no desktop to start a session on. Copy the message instead.</span>}
              {desktops.length > 0 && (
                <select value={choice} onChange={e => setChoice(e.target.value)} title={`No open task of yours has PR ${info.pr}, so the session belongs to no task`}>
                  {desktops.map(desktop => (
                    <option key={desktop.number} value={`${DESKTOP_CHOICE}${desktop.number}`}>{describeDesktop(desktop)}</option>
                  ))}
                </select>
              )}
              {target.state === 'ready' && target.task && (
                <select value={choice} onChange={e => setChoice(e.target.value)}>
                  {target.sessions.map(session => (
                    <option key={session.id} value={session.id}>{describeSession(session)}</option>
                  ))}
                  <option value={NEW_SESSION}>
                    New session for #{target.task.key}{target.task.desktop ? ` on desktop ${target.task.desktop}` : ''}
                  </option>
                </select>
              )}
            </label>
            <button className="decision-send" onClick={send} disabled={!text.trim() || !choice || isSending}>
              {isSending ? 'Sending…' : coldTokens ? 'Send anyway' : 'Send'}
            </button>
            {chosenSession && (
              <button className="decision-link-button" onClick={() => openChat(target.workspace, chosenSession)}>Open chat</button>
            )}
            <button className="decision-link-button" onClick={copyMessage} disabled={!text.trim()} title="Copies the whole message with the PR, the thread or the report's text, and the question">
              Copy message
            </button>
          </div>
          {coldTokens > 0 && (
            <div className="decision-cold">
              The cache of this session is gone, so sending the message sends its whole conversation again:{' '}
              <strong>{formatTokens(coldTokens)} tokens</strong>. A new session gets only the basics of the task (its last status,
              PRs and branches) with your decision.
              <button className="decision-link-button" onClick={() => setChoice(NEW_SESSION)}>Use a new session instead</button>
            </div>
          )}
          {copyNote && <div className="decision-hint">{copyNote}</div>}
        </>
      )}
      {problem && <div className="decision-problem">{problem}</div>}
    </div>
  );
}
