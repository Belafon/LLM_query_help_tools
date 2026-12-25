// Pure functions: one Claude session as the Sessions page shows it, and the whole answer of GET /library.
const { findTaskNumbers } = require('../work/taskModel');
const { findLeadingNumbers } = require('../work/sessionLinks');
const { sortFolders, folderOfSession } = require('./library');

// A text with more numbers is a list of tasks, not the description of one piece of work
const MAX_TASKS_IN_TEXT = 3;

const unique = values => [...new Set(values)];

// The tasks a session is about: named in its title or first prompt, in the branches and copies it made, or
// mentioned much more often than any other. `isTaskNumber` leaves out years, ports and the like.
function findSessionTasks(session, isTaskNumber) {
  const pullRequests = new Set(session.pullRequestNumbers || []);
  const isTask = number => isTaskNumber(number) && !pullRequests.has(number);
  const fewTasks = numbers => {
    const tasks = (numbers || []).filter(isTask);
    return tasks.length <= MAX_TASKS_IN_TEXT ? tasks : [];
  };
  const names = [...(session.worktrees || []).flatMap(({ folder, branch }) => [folder, branch]), ...(session.createdBranches || [])].filter(Boolean);
  return unique([
    ...fewTasks(session.titleNumbers),
    ...fewTasks(session.firstPromptNumbers),
    ...names.flatMap(findTaskNumbers).filter(isTask),
    ...(session.numberCounts ? findLeadingNumbers(session, isTask) : [])
  ]);
}

const branchesOf = session => unique([...(session.worktrees || []).map(({ branch }) => branch).filter(Boolean), ...(session.createdBranches || [])]);

// `facts` are readCockpitFacts(): the check for task numbers and the links to tasks of My work
function toSessionView(session, library, facts) {
  const entry = library.sessions[session.id] || {};
  return {
    id: session.id,
    title: session.title,
    about: entry.about || null,
    aboutBy: entry.about ? entry.aboutBy || null : null,
    folderId: folderOfSession(library, session.id),
    placedBy: entry.placedBy || null,
    placedInRun: entry.placedInRun || null,
    cwd: session.cwd,
    startedAt: session.startedAt || null,
    lastActivityAt: session.lastActivityAt,
    isOpen: Boolean(session.isOpen),
    isWorking: Boolean(session.isWorking),
    isWaiting: Boolean(session.isWaiting),
    isTurnFinished: session.isTurnFinished !== false,
    tasks: findSessionTasks(session, facts.isTaskNumber),
    pullRequests: session.pullRequestNumbers || [],
    branches: branchesOf(session),
    worktrees: session.worktrees || [],
    linkedTask: facts.findLinkedTask(session.id)
  };
}

const newestFirst = (a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || ''));

// Sessions whose transcript is gone keep their entry in the library, but are shown and counted nowhere
function buildLibraryView({ library, sessions, facts, sort, devops }) {
  const views = sessions.map(session => toSessionView(session, library, facts)).sort(newestFirst);
  return {
    folders: sortFolders(library.folders),
    sessions: views,
    unsortedCount: views.filter(view => view.folderId === null).length,
    sort,
    devops
  };
}

module.exports = { findSessionTasks, branchesOf, toSessionView, buildLibraryView, newestFirst };
