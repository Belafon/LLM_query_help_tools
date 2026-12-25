// Short texts about sessions for Claude's sorting, made by script from the summary of the transcript reader.
// Claude reads only these, never whole transcripts, so a sort costs little of the user's limit.
const { findSessionTasks, branchesOf } = require('./sessionViews');

const MAX_DIGEST_LENGTH = 2000;
const TITLE_LENGTH = 120;
const COMPACT_PROMPT_LENGTH = 120;
const LAST_ANSWER_LENGTH = 300;
const SHOWN_FOLDERS = 5;
const SHOWN_NUMBERS = 6;
const FOLDER_DEPTH = 6;

const shorten = (text, length) => {
  const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
  return oneLine.length > length ? `${oneLine.slice(0, length - 1).trimEnd()}…` : oneLine;
};

// A transcript must not be able to close the tag around its digest and pretend to be the question
const neutralize = text => String(text || '').replace(/<\/?\s*(session|sessions|library|folder)\b/gi, match => match.replace('<', '‹'));

// "2026-12-01 14:05", in the time zone of this PC, like the user remembers it
function describeTime(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return 'unknown';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const describeDay = iso => describeTime(iso).slice(0, 10);

// The last folder name of a path from Windows or Linux
const folderName = folder => (String(folder || '').split(/[\\/]+/).filter(Boolean).pop() || String(folder || ''));

function describeSize(tokens) {
  if (!tokens) return 'unknown';
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k tokens` : `${tokens} tokens`;
}

function changedFolders(session) {
  const folders = (session.workFolders || []).map(folder => folder.split('/').slice(0, FOLDER_DEPTH).join('/'));
  return [...new Set(folders)].slice(0, SHOWN_FOLDERS);
}

function listOrNone(values) {
  return values.length ? values.join(', ') : 'none';
}

// About 1 to 2 kB: what the session was about, where it ran and what it touched
function buildDigest(session, facts) {
  const worktrees = (session.worktrees || []).map(({ folder, branch }) => (branch ? `${folder} (branch ${branch})` : folder));
  const lines = [
    `Session ${session.id}`,
    `Title: ${shorten(session.title, TITLE_LENGTH)}`,
    `Started: ${describeTime(session.startedAt || session.lastActivityAt)}, last activity: ${describeTime(session.lastActivityAt)}, size: ${describeSize(session.tokens)}`,
    `Ran in: ${session.cwd || 'unknown'} (folder name ${folderName(session.cwd)})`,
    `Task numbers: ${listOrNone(findSessionTasks(session, facts.isTaskNumber))}; PRs: ${listOrNone((session.pullRequestNumbers || []).slice(0, SHOWN_NUMBERS))}; branches it made: ${listOrNone(branchesOf(session).slice(0, SHOWN_NUMBERS))}`,
    `Repo copies it made: ${listOrNone(worktrees.slice(0, SHOWN_FOLDERS))}`,
    `Changed files in: ${listOrNone(changedFolders(session))}`,
    'First prompts of the user:',
    ...((session.prompts && session.prompts.length ? session.prompts : [session.lastQuestion || '']).map(prompt => `- ${shorten(prompt, 200)}`)),
    `Last question: ${shorten(session.lastQuestion, 300) || 'none'}`,
    `Last answer: ${shorten(session.lastAnswer, LAST_ANSWER_LENGTH) || 'none'}`
  ];
  return neutralize(lines.join('\n')).slice(0, MAX_DIGEST_LENGTH);
}

// One line for the first look at all sessions, when the library gets its structure
function buildCompactLine(session, facts) {
  const tasks = findSessionTasks(session, facts.isTaskNumber);
  const firstPrompt = (session.prompts && session.prompts[0]) || session.lastQuestion || '';
  return neutralize([
    session.id.slice(0, 8),
    describeDay(session.startedAt || session.lastActivityAt),
    `ran in ${folderName(session.cwd)}`,
    tasks.length ? `tasks ${tasks.join(' ')}` : 'no task',
    shorten(session.title, TITLE_LENGTH),
    shorten(firstPrompt, COMPACT_PROMPT_LENGTH)
  ].join(' | '));
}

module.exports = { buildDigest, buildCompactLine, describeTime, describeDay, folderName, shorten, neutralize };
