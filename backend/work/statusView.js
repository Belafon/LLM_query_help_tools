// Pure functions: they turn the status history of a task into what the pages show.
const { subtaskId } = require('./taskKeys');
const { toOneLine } = require('../taskStatus/statusHistory');

const WORK_WITHOUT_REPORT_MS = 5 * 60 * 1000;

const isFromDevops = entry => entry.source === 'devops';
const newest = entries => entries[entries.length - 1] || null;

// Which subtask a status belongs to. The title is null when the subtask is deleted.
const nameSubtask = (titles, subtask = null) => ({ subtask, subtaskTitle: titles.get(subtask) || null });

const titlesOf = subtasks => new Map(subtasks.map((subtask, index) => [subtaskId(subtask, index), toOneLine(subtask.title) || 'Without a title']));

// An event in DevOps says what happened last, but not what comes next
function toStatusView(status, event, titles) {
  const isEventNewer = event && Date.parse(event.at) > Date.parse(status.at);
  const { last = '', at: lastAt, source: lastSource } = isEventNewer ? event : status;
  const { at, now, next = '', needsYou = '', step = '', sessionId = null } = status;
  return { ...nameSubtask(titles, status.subtask), at, now, last, lastAt, lastSource, next, needsYou, step, sessionId };
}

// One session can work on several tasks, so a report for another task explains its later work too
function hasUnreportedWork(sessions, status, lastReports) {
  return sessions.some(({ id, lastWorkAt }) => {
    const reportedAt = Math.max(Date.parse(status.at), Date.parse(lastReports.get(id) || status.at));
    return Boolean(lastWorkAt) && Date.parse(lastWorkAt) - reportedAt > WORK_WITHOUT_REPORT_MS;
  });
}

// The session in which the user answers what a status needs, when it is one of the task's sessions. The chat needs its folder.
function findAskingSession(report, sessions) {
  const session = report.askedIn && sessions.find(({ id }) => id === report.askedIn);
  return session ? { id: session.id, title: session.title || '', cwd: session.cwd || null } : null;
}

// `reports` are of Claude or the user, and the newest one is shown. `latest` has the last report of each part
// that can need something from the user. `allSessions` are the sessions of the whole task.
function describePart({ reports, latest, event = null, sessions, allSessions = sessions, lastReports, statusCount, titles }) {
  const shown = newest(reports);
  return {
    status: shown ? toStatusView(shown, event, titles) : null,
    // Without a report the page still shows what happened last in DevOps, such as a merged PR
    lastEvent: !shown && event ? { text: event.last, at: event.at } : null,
    openNeeds: latest
      .filter(report => report && report.needsYou)
      .map(report => ({ ...nameSubtask(titles, report.subtask), text: report.needsYou, at: report.at, askedIn: findAskingSession(report, allSessions) }))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    isStatusMaybeOld: Boolean(shown) && hasUnreportedWork(sessions, shown, lastReports),
    statusCount
  };
}

// `history` is oldest first. `sessions` are all sessions of the task.
function describeStatuses({ history, subtasks, sessions, lastReports }) {
  const titles = titlesOf(subtasks);
  const reports = history.filter(entry => !isFromDevops(entry));
  const reportsOf = id => reports.filter(({ subtask = null }) => subtask === id);
  return {
    task: describePart({
      reports, titles,
      // What a deleted subtask needed is not open any more
      latest: [null, ...titles.keys()].map(id => newest(reportsOf(id))),
      event: newest(history.filter(isFromDevops)),
      sessions, lastReports,
      statusCount: history.length
    }),
    subtasks: new Map(subtasks.map((subtask, index) => {
      const id = subtaskId(subtask, index);
      const ownReports = reportsOf(id);
      const ownSessions = sessions.filter(session => (subtask.sessions || []).includes(session.id));
      return [id, describePart({
        reports: ownReports, latest: [newest(ownReports)], sessions: ownSessions, allSessions: sessions, lastReports, statusCount: ownReports.length, titles
      })];
    }))
  };
}

// Newest first, for the history that the user opens
function toHistoryView(history, subtasks) {
  const titles = titlesOf(subtasks);
  return history
    .map(({ at, source, subtask, now = '', last = '', next = '', needsYou = '', step = '' }) => ({ at, source, ...nameSubtask(titles, subtask), now, last, next, needsYou, step }))
    .reverse();
}

module.exports = { describeStatuses, toHistoryView };
