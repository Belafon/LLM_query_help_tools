const EFFORT_NAMES = { XS: 'extra small', S: 'small', M: 'medium', L: 'large', XL: 'extra large' };

export function countOf(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function describeAge(isoTime, now) {
  const minutes = Math.floor(Math.max(0, now - new Date(isoTime).getTime()) / 60000);
  if (Number.isNaN(minutes)) return 'at an unknown time';
  if (minutes < 1) return 'less than a minute ago';
  if (minutes < 60) return `${countOf(minutes, 'minute')} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${countOf(hours, 'hour')} ago` : `${countOf(Math.floor(hours / 24), 'day')} ago`;
}

/** 191322 becomes "191k", 1250000 "1.3M". */
export function shortTokens(tokens) {
  if (tokens >= 1e6) return `${(tokens / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
}

/**
 * Counts the remaining time itself, because the answer of the backend can be a minute old.
 * "text" is short for a label, "detail" says the whole cost for its tooltip.
 */
export function describeCache({ cache, tokens }, now) {
  const minutesLeft = cache?.warmUntil ? (new Date(cache.warmUntil).getTime() - now) / 60000 : 0;
  if (minutesLeft > 0) {
    const minutes = minutesLeft < 1 ? 'less than 1' : Math.floor(minutesLeft);
    return { isWarm: true, text: `Cache is warm for ${minutes} more min`, detail: '' };
  }
  if (!tokens) return { isWarm: false, text: 'Cache is gone', detail: '' };
  return {
    isWarm: false,
    text: `Cache is gone, ${shortTokens(tokens)} tokens`,
    detail: `The next prompt sends all ${tokens.toLocaleString('en-US')} tokens of the conversation again`,
  };
}

/** "XS-S" becomes "XS-S (extra small to small)". */
export function describeEffort(effort) {
  const names = effort.split(/[-–]/).map(size => EFFORT_NAMES[size.trim()]);
  return names.every(Boolean) ? `${effort} (${names.join(' to ')})` : effort;
}

export function describeFilesOnDisk({ repoCopies, otherFiles }) {
  const parts = [];
  if (repoCopies) parts.push(countOf(repoCopies, 'repo copy', 'repo copies'));
  if (otherFiles) parts.push(countOf(otherFiles, 'other file'));
  return parts.join(', ');
}

/** "4346+4345" becomes "#4346 and #4345". */
export const describeKey = key => key.split('+').map(id => `#${id}`).join(' and ');

/** "11 Dec, 13:40" */
export function describeMoment(isoTime) {
  const date = new Date(isoTime);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  return date.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The states of all DevOps tasks that are done together, usually just one: "Active" or "Active and Review". */
export const describeStates = items => [...new Set(items.map(item => item.state))].join(' and ');

/** For a task that has not started by its state: "Has PR 2954, but DevOps still says New". Empty without a PR. */
export function describeStateBehind({ pullRequests = [], items }) {
  if (!pullRequests.length) return '';
  const names = `${pullRequests.length === 1 ? 'PR' : 'PRs'} ${pullRequests.map(({ id }) => id).join(', ')}`;
  return `Has ${names}, but DevOps still says ${describeStates(items)}`;
}

const STAGE_WORDS = { none: 'None', draft: 'Draft', mixed: 'Mixed', published: 'Published', merged: 'Merged' };

/**
 * How far the pull requests of an active task are: one word for its tag, and for the tooltip which ones they are, like
 * "Pull requests: 1 draft (Api 12), 2 merged (Web 10, Lib 11)". Null when the backend does not say it.
 */
export function describePullRequestStage({ pullRequestStage, pullRequests = [], otherPullRequests = [] }) {
  const word = STAGE_WORDS[pullRequestStage];
  if (!word) return null;
  const all = [...pullRequests, ...otherPullRequests];
  const parts = [
    ['draft', all.filter(({ isDraft, isMerged }) => isDraft && !isMerged)],
    ['published', all.filter(({ isDraft, isMerged }) => !isDraft && !isMerged)],
    ['merged', all.filter(({ isMerged }) => isMerged)],
  ].filter(([, list]) => list.length > 0)
    .map(([name, list]) => `${list.length} ${name} (${list.map(({ repo, id }) => `${repo} ${id}`).join(', ')})`);
  return { word, detail: parts.length ? `Pull requests: ${parts.join(', ')}` : 'No pull request yet' };
}

const MAX_TURN_LENGTH = 120;
const MAX_SUBTASK_LENGTH = 60;

const shorten = (text, maxLength) => (text.length > maxLength ? `${text.slice(0, maxLength).trim()}…` : text);

/** Names the subtask that a status is about, for the middle of a sentence. Empty when it is about the whole task. */
export function describeSubtask({ subtask, subtaskTitle }) {
  if (subtask == null) return '';
  return subtaskTitle ? `subtask “${shorten(subtaskTitle, MAX_SUBTASK_LENGTH)}”` : 'a deleted subtask';
}

/** What the statuses ask from the user is more exact than what the pull requests tell. */
export const isTurnInStatus = ({ openNeeds = [], isStatusMaybeOld }) => openNeeds.length > 0 && !isStatusMaybeOld;

/** "askedIn" is the session in which the user answers, or null. */
export function findTurn(task) {
  if (!isTurnInStatus(task)) return task.turn;
  const [newest, ...others] = task.openNeeds;
  const more = others.length > 0 ? ` (and ${others.length} more)` : '';
  return { who: 'you', text: `Needs you: ${shorten(newest.text, MAX_TURN_LENGTH)}${more}`, askedIn: newest.askedIn || null };
}
