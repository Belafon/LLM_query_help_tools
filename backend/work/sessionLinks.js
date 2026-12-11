// Pure functions: they decide which Claude session belongs to which task, and say why in one sentence.
const { containsNumber } = require('./taskModel');
const { settingsOf, sharesNumber, subtasksOf } = require('./taskKeys');

// A text with more task numbers is a list of tasks, not a description of one piece of work
const MAX_TASKS_IN_TEXT = 3;
const MAX_LEADING_TASKS = 3;
const MIN_MENTIONS = 10;
const LEAD_OVER_OTHERS = 2;
// In real sessions, the task somebody works on is in at least every fifth text, and a task met on the way in every tenth
const MIN_SHARE_OF_TEXTS = 0.15;
// A task that is only listed in a pasted text is hardly mentioned again
const MIN_SHARE_OF_PROMPT_TASK = 0.25;

// Sessions also contain PR numbers, years and ports. Work item numbers of one project lie close together,
// so a number outside the range of the open ones is not counted as a task.
function createTaskNumberCheck(openIds) {
  const [lowest, highest] = [Math.min(...openIds), Math.max(...openIds)];
  return number => number >= lowest && number <= highest;
}

// The few tasks that are mentioned much more often than every other one. None, when the session goes through many tasks.
function findLeadingNumbers({ numberCounts, textCount }, isTaskNumber) {
  const minMentions = Math.max(MIN_MENTIONS, MIN_SHARE_OF_TEXTS * textCount);
  const ranked = [...numberCounts].filter(([number]) => isTaskNumber(number)).sort((a, b) => b[1] - a[1]);
  for (let size = 1; size <= MAX_LEADING_TASKS && size <= ranked.length; size += 1) {
    const weakest = ranked[size - 1][1];
    const nextOne = ranked[size] ? ranked[size][1] : 0;
    if (weakest < minMentions) return [];
    if (weakest >= LEAD_OVER_OTHERS * nextOne) return ranked.slice(0, size).map(([number]) => number);
  }
  return [];
}

function describeSession(session, isTaskNumber) {
  const numbersIfFew = numbers => {
    const taskNumbers = numbers.filter(isTaskNumber);
    return taskNumbers.length <= MAX_TASKS_IN_TEXT ? taskNumbers : [];
  };
  const mentionsOf = number => session.numberCounts.get(number) || 0;
  const mostMentions = Math.max(0, ...[...session.numberCounts.keys()].filter(isTaskNumber).map(mentionsOf));
  return {
    titleNumbers: numbersIfFew(session.titleNumbers),
    promptNumbers: numbersIfFew(session.firstPromptNumbers).filter(number => mentionsOf(number) >= MIN_SHARE_OF_PROMPT_TASK * mostMentions),
    branches: [...session.worktrees.map(worktree => worktree.branch).filter(Boolean), ...session.createdBranches],
    folders: session.worktrees.map(worktree => worktree.folder),
    leadingNumbers: findLeadingNumbers(session, isTaskNumber)
  };
}

function reasonForNumber(number, facts) {
  if (facts.titleNumbers.includes(number)) return `The title of the session names #${number}`;
  if (facts.promptNumbers.includes(number)) return `The first prompt of the session names #${number}`;
  const branch = facts.branches.find(name => containsNumber(name, number));
  if (branch) return `The session created the branch ${branch}`;
  const folder = facts.folders.find(name => containsNumber(name, number));
  if (folder) return `The session created the repo copy ${folder}`;
  return facts.leadingNumbers.includes(number) ? `The session mentions #${number} much more often than other tasks` : null;
}

const list = value => (Array.isArray(value) ? value : []);

function sessionIdsByHand(settings) {
  return [settings, ...subtasksOf(settings)].flatMap(({ sessions }) => list(sessions));
}

// Returns for every task key its sessions as { session, linkedBecause }, newest first
function linkSessions({ tasks, sessions, taskSettings = {}, reportedLinks = {}, openIds }) {
  const isTaskNumber = createTaskNumberCheck(openIds);
  const described = sessions
    .map(session => ({ session, facts: describeSession(session, isTaskNumber) }))
    .sort((a, b) => b.session.lastActivityAt.localeCompare(a.session.lastActivityAt));

  return new Map(tasks.map(task => {
    const settings = settingsOf(taskSettings, task.key);
    const byHand = sessionIdsByHand(settings);
    const refused = list(settings.notSessions);
    const links = described.map(({ session, facts }) => {
      if (byHand.includes(session.id)) return { session, linkedBecause: 'You linked this session to the task by hand' };
      if (refused.includes(session.id)) return null;
      const hasReported = list(reportedLinks[session.id]).some(key => sharesNumber(key, task.key));
      if (hasReported) return { session, linkedBecause: 'The session reported a status for this task' };
      const linkedBecause = task.items.map(item => reasonForNumber(item.id, facts)).find(Boolean);
      return linkedBecause ? { session, linkedBecause } : null;
    });
    return [task.key, links.filter(Boolean)];
  }));
}

module.exports = { linkSessions, findLeadingNumbers };
