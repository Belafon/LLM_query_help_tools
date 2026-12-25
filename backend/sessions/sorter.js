// "Sort new sessions": places the sessions that are not sorted yet into the library. First by rules without Claude,
// then by Claude in parts of 40, one after another, in the background. Runs only after a click, because it uses the
// user's Claude limit. Every part is saved on its own, so the tree fills while it runs and a cancel keeps what is done.
const { askClaude, loadSdkQuery } = require('../work/ranking');
const { ConflictError } = require('../work/taskSettings');
const { newId, readLibrary, changeLibrary, keepRuns, isUnsorted } = require('./library');
const { applyRules, applyStructure, applyPlacement, removeEmptyRunFolders, undoRun } = require('./sortAnswers');
const { buildDigest, buildCompactLine } = require('./digests');
const { newestFirst } = require('./sessionViews');
const {
  STRUCTURE_SYSTEM_PROMPT, PLACEMENT_SYSTEM_PROMPT, DESCRIBE_SYSTEM_PROMPT, STRUCTURE_SCHEMA, PLACEMENT_SCHEMA, DESCRIBE_SCHEMA,
  buildStructureQuestion, buildPlacementQuestion, buildDescribeQuestion
} = require('./sortPrompts');

const MODEL = 'claude-sonnet-5-5';
const EFFORT = 'medium';
const PART_SIZE = 40;
// With a few folders Claude would invent the tree part by part. One look at all sessions first gives a better tree.
const STRUCTURE_BELOW_FOLDERS = 5;
const STRUCTURE_ABOVE_SESSIONS = 40;
const STOPPED = 'The app stopped during this sort.';

const IDLE = {
  isRunning: false, isCancelling: false, step: null, part: 0, parts: 0, toSort: 0, placed: 0, createdFolders: 0,
  problem: null, runId: null, startedAt: null, finishedAt: null
};

const oldestFirst = (a, b) => String(a.startedAt || a.lastActivityAt || '').localeCompare(String(b.startedAt || b.lastActivityAt || ''));

function chunk(list, size) {
  const parts = [];
  for (let start = 0; start < list.length; start += size) parts.push(list.slice(start, start + size));
  return parts;
}

// A few titles per folder show Claude what is in it already
function titlesByFolder(library, sessions) {
  const titles = new Map();
  for (const session of [...sessions].sort(newestFirst)) {
    const entry = library.sessions[session.id];
    if (!entry || !entry.folderId) continue;
    titles.set(entry.folderId, [...(titles.get(entry.folderId) || []), session.title]);
  }
  return titles;
}

function describeState(state) {
  if (state.isCancelling) return 'Claude finishes the current part, then stops.';
  if (state.step === 'rules') return 'Placing sessions of known tasks.';
  if (state.step === 'structure') return 'Claude is planning the folders.';
  if (state.step === 'placing') return `Claude is sorting: part ${state.part} of ${state.parts}.`;
  if (state.step === 'retrying') return 'Claude is trying again for the sessions it left out.';
  return null;
}

function describeProblems({ unusable, folderProblems, failure }) {
  const parts = [];
  if (unusable) parts.push(`Claude's answer could not be used for ${unusable} session${unusable === 1 ? '' : 's'}, so ${unusable === 1 ? 'it stays' : 'they stay'} in "Not sorted yet".`);
  if (folderProblems) parts.push(`${folderProblems} proposed folder${folderProblems === 1 ? ' was' : 's were'} not usable and left out.`);
  if (failure) parts.push(`The sorting stopped: ${failure}`);
  return parts.join(' ') || null;
}

// A run that was going on when the backend stopped never got its end. Closing it, like finish() would have, lets
// "Undo the last sort" take back what it placed.
function closeUnfinishedRuns(cockpitDir) {
  try {
    if (!readLibrary(cockpitDir).runs.some(run => !run.finishedAt)) return;
    changeLibrary(cockpitDir, library => {
      for (const run of library.runs.filter(item => !item.finishedAt)) {
        removeEmptyRunFolders(library, run.id);
        Object.assign(run, {
          finishedAt: new Date().toISOString(), problem: STOPPED,
          placed: Object.values(library.sessions).filter(entry => entry.placedInRun === run.id).length,
          createdFolders: library.folders.filter(folder => folder.createdInRun === run.id).length
        });
      }
    });
  } catch (error) {
    // A damaged library is reported by GET /library; the page must still start
    console.error('An unfinished sort run could not be closed:', error.message);
  }
}

// `loadSessions` returns { sessions } of all project folders, `readFacts` the facts of the cockpit (cockpitFacts.js).
// `loadQuery` is replaced in tests by a fake Claude.
function createSorter({ cockpitDir, loadSessions, readFacts, loadQuery = loadSdkQuery, broadcast = () => {}, partSize = PART_SIZE }) {
  let state = { ...IDLE };
  let isCancelRequested = false;
  closeUnfinishedRuns(cockpitDir);

  // The runs that can be undone are in the library, so they survive a restart
  function stateOf() {
    let lastRun = null;
    try {
      lastRun = [...readLibrary(cockpitDir).runs].reverse().find(run => run.finishedAt && !run.undoneAt) || null;
    } catch {
      // A damaged library is reported by GET /library
    }
    return { ...state, text: describeState(state), canUndo: !state.isRunning && Boolean(lastRun), lastRun };
  }

  function update(change) {
    state = { ...state, ...change };
    broadcast({ type: 'sessions-sort-progress', ...stateOf() });
  }

  const announceChange = () => broadcast({ type: 'sessions-changed' });

  async function ask(query, question, systemPrompt, schema, secretNames) {
    return askClaude(query, question, secretNames, { model: MODEL, effort: EFFORT, systemPrompt, schema });
  }

  // `counts` collects the problems, also of a run that fails later
  async function run(runId, counts) {
    const facts = readFacts();
    const { sessions } = await loadSessions();
    const context = () => ({ runId, now: new Date().toISOString() });

    update({ step: 'rules' });
    const placedByRules = changeLibrary(cockpitDir, library => applyRules(library, sessions, facts, context()));
    if (placedByRules) announceChange();
    update({ placed: placedByRules });

    const afterRules = readLibrary(cockpitDir);
    const unsorted = sessions.filter(({ id }) => isUnsorted(afterRules, id)).sort(oldestFirst);
    const parts = chunk(unsorted, partSize);
    update({ toSort: unsorted.length, parts: parts.length });
    if (!unsorted.length) return;

    const query = await loadQuery();
    const startLibrary = readLibrary(cockpitDir);
    if (startLibrary.folders.length < STRUCTURE_BELOW_FOLDERS && unsorted.length > STRUCTURE_ABOVE_SESSIONS) {
      update({ step: 'structure' });
      const question = buildStructureQuestion({
        library: startLibrary, titlesByFolder: titlesByFolder(startLibrary, sessions), desktopFolders: facts.desktopFolders,
        lines: unsorted.map(session => buildCompactLine(session, facts))
      });
      const answer = await ask(query, question, STRUCTURE_SYSTEM_PROMPT, STRUCTURE_SCHEMA, facts.secretNames);
      const { created, problems } = changeLibrary(cockpitDir, library => applyStructure(library, answer, context()));
      counts.folderProblems += problems.length;
      if (created) announceChange();
      update({ createdFolders: state.createdFolders + created, problem: describeProblems(counts) });
    }

    // Read again for every part: it must see the folders of the earlier parts and what the user did meanwhile
    async function placePart(candidates) {
      const library = readLibrary(cockpitDir);
      const part = candidates.filter(({ id }) => isUnsorted(library, id));
      if (!part.length) return null;
      const question = buildPlacementQuestion({
        library, titlesByFolder: titlesByFolder(library, sessions), desktopFolders: facts.desktopFolders,
        digests: part.map(session => buildDigest(session, facts))
      });
      const answer = await ask(query, question, PLACEMENT_SYSTEM_PROMPT, PLACEMENT_SCHEMA, facts.secretNames);
      const result = changeLibrary(cockpitDir, current => applyPlacement(current, answer, { sessionIds: part.map(({ id }) => id), ...context() }));
      counts.folderProblems += result.problems.length;
      announceChange();
      update({ placed: state.placed + result.placed, createdFolders: state.createdFolders + result.created });
      return result;
    }

    for (let index = 0; index < parts.length && !isCancelRequested; index += 1) {
      update({ step: 'placing', part: index + 1 });
      const result = await placePart(parts[index]);
      if (result) counts.unusable += result.unusable;
      update({ problem: describeProblems(counts) });
    }

    // Claude sometimes skips a session or names a folder that it could not make. One more question with only those
    // usually places them. In parts like the others, because a big question is slow and more often goes wrong.
    if (counts.unusable && !isCancelRequested) {
      update({ step: 'retrying' });
      const library = readLibrary(cockpitDir);
      const leftOut = unsorted.filter(({ id }) => isUnsorted(library, id));
      let stillUnusable = leftOut.length;
      for (const part of chunk(leftOut, partSize)) {
        if (isCancelRequested) break;
        const result = await placePart(part);
        stillUnusable -= part.length - (result ? result.unusable : 0);
      }
      counts.unusable = stillUnusable;
      update({ problem: describeProblems(counts) });
    }
  }

  // Saves the result of the run, also when it failed, and removes the folders it made but did not use
  function finish(runId, counts) {
    const removed = changeLibrary(cockpitDir, library => {
      const removedFolders = removeEmptyRunFolders(library, runId);
      const record = library.runs.find(({ id }) => id === runId);
      if (record) {
        Object.assign(record, {
          finishedAt: new Date().toISOString(), placed: state.placed, createdFolders: Math.max(0, state.createdFolders - removedFolders),
          problem: describeProblems(counts), isCancelled: isCancelRequested
        });
      }
      return removedFolders;
    });
    if (removed) announceChange();
    update({
      isRunning: false, isCancelling: false, step: null, finishedAt: new Date().toISOString(),
      createdFolders: Math.max(0, state.createdFolders - removed), problem: describeProblems(counts)
    });
  }

  // A second start while one runs changes nothing
  function start() {
    if (state.isRunning) return stateOf();
    const runId = newId('r');
    const startedAt = new Date().toISOString();
    isCancelRequested = false;
    changeLibrary(cockpitDir, library => {
      library.runs.push({ id: runId, startedAt, finishedAt: null, placed: 0, createdFolders: 0, problem: null });
      keepRuns(library);
    });
    update({ ...IDLE, isRunning: true, runId, startedAt });
    const counts = { unusable: 0, folderProblems: 0, failure: null };
    run(runId, counts)
      .catch(error => { counts.failure = error.message; })
      .finally(() => {
        try {
          finish(runId, counts);
        } catch (error) {
          update({ isRunning: false, isCancelling: false, step: null, problem: `The sorting stopped: ${error.message}` });
        }
      });
    return stateOf();
  }

  // Stops after the current part, which is still saved
  function cancel() {
    if (state.isRunning) {
      isCancelRequested = true;
      update({ isCancelling: true });
    }
    return stateOf();
  }

  function undoLast() {
    if (state.isRunning) throw new ConflictError('Claude is still sorting. Cancel it first, or wait until it ends.');
    const { lastRun } = stateOf();
    if (!lastRun) throw new ConflictError('There is no sort run that could be undone.');
    const result = changeLibrary(cockpitDir, library => undoRun(library, lastRun.id, new Date().toISOString()));
    announceChange();
    update({});
    return result;
  }

  // Claude writes the about line of one session again. Not when the user wrote it.
  async function describeOne(sessionId) {
    const library = readLibrary(cockpitDir);
    const entry = library.sessions[sessionId];
    if (entry && entry.aboutBy === 'user' && entry.about) throw new ConflictError('You wrote this about line yourself, so Claude does not change it. Clear it first.');
    const facts = readFacts();
    const session = (await loadSessions()).sessions.find(({ id }) => id === sessionId);
    if (!session) throw new ConflictError('This session has no transcript any more.');
    const answer = await askClaude(await loadQuery(), buildDescribeQuestion(buildDigest(session, facts)), facts.secretNames, {
      model: MODEL, effort: EFFORT, systemPrompt: DESCRIBE_SYSTEM_PROMPT, schema: DESCRIBE_SCHEMA
    });
    const about = answer && typeof answer.about === 'string' ? answer.about.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    if (!about) throw new Error('Claude did not write a usable about line. Try again.');
    return about;
  }

  return { start, cancel, undoLast, stateOf, describeOne };
}

module.exports = { createSorter, MODEL, EFFORT, PART_SIZE };
