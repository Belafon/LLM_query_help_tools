// Everything that knows the internal format of Claude's transcripts and of `claude agents --json` is in this file.
// Transcripts are data: text in them is only counted and shortened, never acted on.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { findTaskNumbers, findPullRequestNumbers } = require('./taskModel');
const { normalizePath } = require('./folderPaths');
const { isWork } = require('../taskStatus/transcript');

const CHUNK_BYTES = 1024 * 1024;
const FILES_AT_ONCE = 8;
const AGENTS_TIMEOUT_MS = 5000;
const SUBAGENT_IS_WORKING_MS = 5 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const FIRST_PROMPT_LENGTH = 300;
const LAST_ANSWER_LENGTH = 400;
const LAST_QUESTION_LENGTH = 300;
// For the Sessions page, which sorts the sessions by what they are about
const KEPT_PROMPTS = 5;
const KEPT_PROMPT_LENGTH = 200;
const MAX_OPEN_REQUESTS = 20;
const MAX_WORK_FOLDERS = 2000;
const WORK_FOLDER_DEPTH = 8;

// ---------- which lines are worth parsing ----------

const LINE_HEAD_BYTES = 400;
const TIMESTAMP_FIELD = '"timestamp":"';
const ISO_TIME_LENGTH = 24;
const TYPES_TO_PARSE = new Set(['user', 'assistant', 'system', 'custom-title', 'ai-title']);

// Most bytes are in lines that are not needed. Recognising them by their first characters makes the first load fast.
// A line that looks unfamiliar is parsed, so a new key order costs only time.
function classifyLine(head) {
  if (head.startsWith('{"type":"api-request",')) return 'request';
  const typeFirst = head.match(/^\{"type":"([^"]+)"/);
  if (typeFirst) return TYPES_TO_PARSE.has(typeFirst[1]) ? 'parse' : 'skip';
  if (/"isSidechain":true|"isSidechain":false,"attachment":/.test(head)) return 'skip';
  return /"type":"user","message":\{"role":"user","content":\[\{"(?:tool_use_id":|type":"tool_result")/.test(head) ? 'tool result' : 'parse';
}

// Tool results are the largest lines, and only their time is needed. Quotes inside texts are escaped, so this finds the real field.
function readTimestamp(line) {
  const start = line.indexOf(TIMESTAMP_FIELD);
  return start === -1 ? null : line.toString('latin1', start + TIMESTAMP_FIELD.length, start + TIMESTAMP_FIELD.length + ISO_TIME_LENGTH);
}

// ---------- texts ----------

const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

function textBlocks(content) {
  if (typeof content === 'string') return [content];
  return Array.isArray(content) ? content.filter(block => block && block.type === 'text' && typeof block.text === 'string').map(block => block.text) : [];
}

// What the user really typed. Claude Code adds its own blocks, and commands such as /clear say nothing about the work.
function readPrompt(content) {
  const text = textBlocks(content).join('\n');
  const command = text.match(/<command-name>\s*(\S+?)\s*<\/command-name>/);
  if (command) {
    const commandArguments = ((text.match(/<command-args>([\s\S]*?)<\/command-args>/) || [])[1] || '').trim();
    return commandArguments ? `${command[1]} ${commandArguments}` : '';
  }
  return text
    // The Sessions page puts the background of a library folder in front of a prompt. Its task numbers and titles
    // belong to other sessions, so they must not decide what this session is about.
    .replace(/<(system-reminder|task-notification|session-library-context|local-command-[a-z]+|bash-[a-z]+|ide_[a-z_]+)\b[^>]*>[\s\S]*?(<\/\1>|$)/g, '')
    .replace(/<\/?pasted_content[^>]*>/g, '')
    .replace(/\[Request interrupted by user[^\]]*\]/g, '')
    .trim();
}

const PASTED_TEXT = /<pasted_content\b[^>]*>[\s\S]*?(<\/pasted_content[^>]*>|$)/g;

// The prompt in one short line for the pages. A pasted block is only named, because it is mostly a log or a page.
function readQuestion(content) {
  const text = textBlocks(content).join('\n').replace(PASTED_TEXT, ' [pasted text] ');
  return shorten(readPrompt(text).replace(/\s+/g, ' '), LAST_QUESTION_LENGTH);
}

// ---------- what Claude did ----------

function splitArguments(text) {
  return (text.match(/"[^"]*"|'[^']*'|\S+/g) || []).map(part => part.replace(/^["']|["']$/g, ''));
}

function findCreatedWorktrees(command) {
  return [...command.matchAll(/\bworktree\s+add\s+([^\n;|&)]+)/g)].map(match => {
    const positional = [];
    let branch = null;
    let isDetached = false;
    const parts = splitArguments(match[1]);
    for (let index = 0; index < parts.length; index += 1) {
      if (parts[index] === '-b' || parts[index] === '-B') branch = parts[index += 1] || null;
      else if (parts[index] === '--reason') index += 1;
      else if (parts[index] === '--detach' || parts[index] === '-d') isDetached = true;
      else if (!parts[index].startsWith('-')) positional.push(parts[index]);
    }
    // A detached copy is made to look at somebody's code, so its starting point is not a branch of this session
    return { folder: positional[0] || '', branch: branch || (isDetached ? null : positional[1] || null) };
  }).filter(worktree => worktree.folder);
}

function findCreatedBranches(command) {
  const created = /\bgit\b[^\n;|&]*?\s(?:checkout\s+-[bB]|switch\s+(?:-[cC]|--create))\s+([^\s;|&)]+)/g;
  return [...command.matchAll(created)].map(match => match[1].replace(/["']/g, ''));
}

const ABSOLUTE_PATH = /(?<![A-Za-z0-9_./\\-])(?:[A-Za-z]:[\\/]|\/[A-Za-z]\/)[^\s"'`;|&<>()*,]+/g;
const CHANGES_A_REPO = /\bgit\b[^\n]*\b(?:commit|push|worktree\s+add)\b/;

function findWorkFolders(toolName, input) {
  if (['Edit', 'Write', 'NotebookEdit'].includes(toolName)) return [input.file_path || input.notebook_path].filter(value => typeof value === 'string');
  if (typeof input.command !== 'string' || !CHANGES_A_REPO.test(input.command)) return [];
  return input.command.match(ABSOLUTE_PATH) || [];
}

// ---------- one transcript ----------

function createSummary() {
  return {
    cwd: null, customTitle: '', aiTitle: '', firstPrompt: '', firstPromptNumbers: [], firstPromptPullRequests: [], prompts: [], startedAt: null,
    textCount: 0, numberCounts: new Map(), worktrees: [], createdBranches: new Set(), workFolders: new Set(),
    tokens: 0, firstRequestTokens: 0, cacheStartedAt: null, cacheMinutes: null,
    lastActivityAt: null, lastWorkAt: null, lastAnswer: '', lastAnswerId: null, lastQuestion: '', lastQuestionAt: null, isTurnFinished: true, stoppedAt: null,
    previousMessageAt: null, currentAnswerId: null, currentAnswerStartedAt: null, compactedAt: null, openRequests: new Map()
  };
}

function countNumbers(summary, text) {
  summary.textCount += 1;
  for (const number of findTaskNumbers(text)) summary.numberCounts.set(number, (summary.numberCounts.get(number) || 0) + 1);
}

function addWorkFolder(summary, folder) {
  if (summary.workFolders.size < MAX_WORK_FOLDERS) {
    summary.workFolders.add(normalizePath(folder).split('/').slice(0, WORK_FOLDER_DEPTH).join('/'));
  }
}

function readRequestLine(summary, head) {
  const request = head.match(/"id":"([^"]+)","timestamp":"([^"]+)"/);
  if (!request) return;
  summary.openRequests.set(request[1], request[2]);
  if (summary.openRequests.size > MAX_OPEN_REQUESTS) summary.openRequests.delete(summary.openRequests.keys().next().value);
}

// Claude in Chrome puts its long instructions in front of what the user typed
const INJECTED_INSTRUCTIONS = /<(browser_instruction)\b[^>]*>[\s\S]*?(<\/\1>|$)/g;

function keepPrompt(summary, prompt) {
  const text = shorten(prompt.replace(INJECTED_INSTRUCTIONS, ' ').replace(/\s+/g, ' ').trim(), KEPT_PROMPT_LENGTH);
  if (!text) return;
  // A compaction can write kept older prompts again
  if (summary.prompts.length < KEPT_PROMPTS && !summary.prompts.includes(text)) summary.prompts.push(text);
}

function readPromptText(summary, prompt) {
  countNumbers(summary, prompt);
  keepPrompt(summary, prompt);
  if (summary.firstPrompt) return;
  summary.firstPrompt = shorten(prompt.replace(/\s+/g, ' '), FIRST_PROMPT_LENGTH);
  summary.firstPromptNumbers = findTaskNumbers(prompt);
  summary.firstPromptPullRequests = findPullRequestNumbers(prompt);
}

function isToolResult(content) {
  return Array.isArray(content) && content.some(block => block && block.type === 'tool_result');
}

function startClaudesTurn(summary, timestamp) {
  summary.previousMessageAt = timestamp || summary.previousMessageAt;
  summary.lastActivityAt = timestamp || summary.lastActivityAt;
  summary.isTurnFinished = false;
  summary.stoppedAt = null;
}

function readUserLine(summary, entry) {
  if (entry.isCompactSummary || !entry.message) return;
  summary.previousMessageAt = entry.timestamp || summary.previousMessageAt;
  if (entry.isMeta) return;
  // Numbers in tool results are not counted, because one list of work items names all of them
  if (isToolResult(entry.message.content)) return startClaudesTurn(summary, entry.timestamp);
  const prompt = readPrompt(entry.message.content);
  if (!prompt) return;
  readPromptText(summary, prompt);
  // A compaction can write kept older prompts again
  if (!summary.compactedAt || !entry.timestamp || entry.timestamp >= summary.compactedAt) {
    summary.lastQuestion = readQuestion(entry.message.content);
    summary.lastQuestionAt = entry.timestamp || summary.lastQuestionAt;
  }
  startClaudesTurn(summary, entry.timestamp);
}

function readUsage(summary, entry) {
  const { id, usage } = entry.message;
  if (!usage) return;
  const requestTokens = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  summary.tokens = requestTokens + (usage.output_tokens || 0);
  summary.firstRequestTokens = summary.firstRequestTokens || requestTokens;

  // One answer is written as several lines, and only the first one follows the message before the answer
  if (id !== summary.currentAnswerId) {
    summary.currentAnswerId = id;
    summary.currentAnswerStartedAt = summary.openRequests.get(entry.requestRef) || summary.previousMessageAt || entry.timestamp;
    summary.openRequests.delete(entry.requestRef);
  }
  const { ephemeral_1h_input_tokens: hour = 0, ephemeral_5m_input_tokens: fiveMinutes = 0 } = usage.cache_creation || {};
  if (hour || fiveMinutes) summary.cacheMinutes = hour >= fiveMinutes ? 60 : 5;
  summary.cacheStartedAt = summary.currentAnswerStartedAt;
}

function readToolUse(summary, { name, input }) {
  if (!input || typeof input !== 'object') return;
  countNumbers(summary, JSON.stringify(input));
  if (typeof input.command === 'string') {
    for (const worktree of findCreatedWorktrees(input.command)) {
      summary.worktrees.push(worktree);
      addWorkFolder(summary, worktree.folder);
    }
    findCreatedBranches(input.command).forEach(branch => summary.createdBranches.add(branch));
  }
  findWorkFolders(name, input).forEach(folder => addWorkFolder(summary, folder));
}

function readAssistantLine(summary, entry) {
  const { message } = entry;
  // For example the usage limit. Claude does not go on by itself after it.
  if (entry.isApiErrorMessage) summary.stoppedAt = entry.timestamp || summary.lastActivityAt;
  if (!message || message.model === '<synthetic>' || entry.isApiErrorMessage) return;
  // A compaction can write kept older messages again. Their numbers are from before it.
  if (summary.compactedAt && entry.timestamp < summary.compactedAt) return;

  readUsage(summary, entry);
  for (const block of Array.isArray(message.content) ? message.content : []) {
    if (block.type === 'tool_use') readToolUse(summary, block);
    if (isWork(block)) summary.lastWorkAt = entry.timestamp || summary.lastWorkAt;
    if (block.type !== 'text' || !block.text.trim()) continue;
    countNumbers(summary, block.text);
    const isSameAnswer = message.id && message.id === summary.lastAnswerId;
    summary.lastAnswer = shorten(isSameAnswer ? `${summary.lastAnswer}\n\n${block.text.trim()}` : block.text.trim(), LAST_ANSWER_LENGTH);
    summary.lastAnswerId = message.id;
  }
  summary.lastActivityAt = entry.timestamp || summary.lastActivityAt;
  summary.previousMessageAt = entry.timestamp || summary.previousMessageAt;
  summary.stoppedAt = null;
  summary.isTurnFinished = message.stop_reason !== 'tool_use' && message.stop_reason !== null;
}

function readCompaction(summary, entry) {
  // Until the next answer the size is an estimate. The compaction counts only the conversation, but every prompt also
  // sends the system prompt, tools and instructions, which is about what the first request of the session contained.
  summary.tokens = ((entry.compactMetadata && entry.compactMetadata.postTokens) || 0) + summary.firstRequestTokens;
  summary.cacheStartedAt = null;
  summary.compactedAt = entry.timestamp;
}

function readEntry(summary, entry) {
  if (!entry || typeof entry !== 'object' || entry.isSidechain) return;
  if (!summary.startedAt && typeof entry.timestamp === 'string' && (entry.type === 'user' || entry.type === 'assistant')) summary.startedAt = entry.timestamp;
  if (entry.type === 'custom-title') summary.customTitle = String(entry.customTitle || '').trim();
  if (entry.type === 'ai-title') summary.aiTitle = String(entry.aiTitle || '').trim();
  if (entry.cwd && !summary.cwd) summary.cwd = entry.cwd;
  // Claude writes HEAD when the folder is not a repo
  if (entry.cwd && entry.gitBranch && entry.gitBranch !== 'HEAD') addWorkFolder(summary, entry.cwd);
  if (entry.type === 'user') readUserLine(summary, entry);
  if (entry.type === 'assistant') readAssistantLine(summary, entry);
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') readCompaction(summary, entry);
}

function readLine(summary, line) {
  const head = line.toString('latin1', 0, LINE_HEAD_BYTES);
  const kind = classifyLine(head);
  if (kind === 'request') readRequestLine(summary, head);
  if (kind === 'tool result') startClaudesTurn(summary, readTimestamp(line));
  if (kind !== 'parse') return;
  try {
    readEntry(summary, JSON.parse(line.toString('utf8')));
  } catch {
    // The format is internal to Claude Code. One strange line must not hide the whole session.
  }
}

// Returns how many bytes of complete lines were read. The rest is a line that is still being written.
async function readNewLines(filePath, start, onLine) {
  let consumed = 0;
  let unfinished = [];
  for await (const chunk of fs.createReadStream(filePath, { start, highWaterMark: CHUNK_BYTES })) {
    let lineStart = 0;
    for (let lineEnd = chunk.indexOf(10); lineEnd !== -1; lineEnd = chunk.indexOf(10, lineStart)) {
      const lastPart = chunk.subarray(lineStart, lineEnd);
      const line = unfinished.length ? Buffer.concat([...unfinished, lastPart]) : lastPart;
      unfinished = [];
      consumed += line.length + 1;
      lineStart = lineEnd + 1;
      if (line.length > 1) onLine(line);
    }
    if (lineStart < chunk.length) unfinished.push(chunk.subarray(lineStart));
  }
  return consumed;
}

// ---------- all transcripts ----------

async function inParallel(items, limit, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

// Claude names a project folder after its path, with every special character replaced by "-"
const projectFolderName = folder => folder.replace(/[^A-Za-z0-9]/g, '-').toLowerCase();

// The folder of Claude's settings and transcripts, on Windows and Linux
const claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

// `folders` null means the transcripts of all project folders, for the Sessions page
async function listTranscripts(projectsDir, folders) {
  const names = folders && folders.map(projectFolderName);
  const projects = (await fs.promises.readdir(projectsDir, { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory())
    // The name of a subfolder's project starts the same way. The folder inside the transcript decides later.
    .filter(entry => !names || names.some(name => entry.name.toLowerCase() === name || entry.name.toLowerCase().startsWith(`${name}-`)));
  const perProject = await Promise.all(projects.map(async project => {
    const projectPath = path.join(projectsDir, project.name);
    const files = await fs.promises.readdir(projectPath).catch(() => []);
    return files.filter(name => name.endsWith('.jsonl')).map(name => path.join(projectPath, name));
  }));
  return perProject.flat();
}

function toSession(id, filePath, summary) {
  const { cacheStartedAt, cacheMinutes } = summary;
  return {
    id,
    filePath,
    cwd: summary.cwd,
    title: summary.customTitle || summary.aiTitle || shorten(summary.firstPrompt, 80),
    prompts: summary.prompts,
    startedAt: summary.startedAt,
    titleNumbers: findTaskNumbers(summary.customTitle || summary.aiTitle),
    firstPromptNumbers: summary.firstPromptNumbers,
    // The PRs that the session is about: the Reviews page lists it with them
    pullRequestNumbers: [...new Set([...findPullRequestNumbers(summary.customTitle || summary.aiTitle), ...summary.firstPromptPullRequests])],
    textCount: summary.textCount,
    numberCounts: summary.numberCounts,
    worktrees: summary.worktrees,
    createdBranches: [...summary.createdBranches],
    workFolders: [...summary.workFolders],
    tokens: summary.tokens,
    cacheWarmUntil: cacheStartedAt && cacheMinutes ? new Date(Date.parse(cacheStartedAt) + cacheMinutes * MINUTE_MS).toISOString() : null,
    lastActivityAt: summary.lastActivityAt,
    lastWorkAt: summary.lastWorkAt,
    lastAnswer: summary.lastAnswer,
    lastQuestion: summary.lastQuestion,
    lastQuestionAt: summary.lastQuestionAt,
    isTurnFinished: summary.isTurnFinished,
    stoppedAt: summary.stoppedAt
  };
}

function createTranscriptReader(projectsDir) {
  const known = new Map();
  let lastRead = Promise.resolve();

  async function update(filePath) {
    const stats = await fs.promises.stat(filePath).catch(() => null);
    if (!stats) return known.delete(filePath);
    let file = known.get(filePath);
    if (file && file.size === stats.size && file.modifiedAt === stats.mtimeMs) return file;
    // Transcripts only grow. A smaller one is a different file under the same name.
    if (!file || stats.size < file.readBytes || stats.ino !== file.fileNumber) file = { readBytes: 0, summary: createSummary() };
    known.set(filePath, file);
    file.readBytes += await readNewLines(filePath, file.readBytes, line => readLine(file.summary, line));
    return Object.assign(file, { size: stats.size, modifiedAt: stats.mtimeMs, fileNumber: stats.ino });
  }

  async function read(folders) {
    const filePaths = await listTranscripts(projectsDir, folders);
    let unreadable = 0;
    // One locked file must not hide the other sessions. A half-read one starts again next time.
    await inParallel(filePaths, FILES_AT_ONCE, filePath => update(filePath).catch(() => {
      known.delete(filePath);
      unreadable += 1;
    }));
    const sessions = filePaths
      .filter(filePath => known.has(filePath))
      .map(filePath => toSession(path.basename(filePath, '.jsonl'), filePath, known.get(filePath).summary))
      // After /clear, a new transcript stays empty until the next prompt
      .filter(session => session.cwd && session.lastActivityAt);
    return { sessions, unreadable };
  }

  return function readSessions(folders) {
    // Two reads at once would count the same new lines twice
    lastRead = lastRead.then(() => read(folders), () => read(folders));
    return lastRead;
  };
}

// ---------- open sessions ----------

function parseAgents(output) {
  const agents = JSON.parse(output);
  const open = new Map();
  for (const { sessionId, pid, status } of agents) {
    // Old background sessions stay in the list without a process. Nobody has them open.
    if (!pid || !sessionId) continue;
    // The same session can be open in two processes
    const { isBusy = false, isWaiting = false, pids = [] } = open.get(sessionId) || {};
    open.set(sessionId, { isBusy: isBusy || status === 'busy', isWaiting: isWaiting || status === 'waiting', pids: [...pids, pid] });
  }
  return open;
}

// Returns null when it is not known which sessions are open
function listOpenSessions() {
  return new Promise(resolve => {
    execFile('claude', ['agents', '--json'], { timeout: AGENTS_TIMEOUT_MS, windowsHide: true, maxBuffer: 10 * CHUNK_BYTES }, (error, output) => {
      try {
        resolve(error ? null : parseAgents(output));
      } catch {
        resolve(null);
      }
    });
  });
}

async function hasWorkingSubagent(session, now) {
  const folder = path.join(session.filePath.replace(/\.jsonl$/, ''), 'subagents');
  const names = (await fs.promises.readdir(folder).catch(() => [])).filter(name => name.endsWith('.jsonl'));
  const changedAt = await Promise.all(names.map(name => fs.promises.stat(path.join(folder, name)).then(stats => stats.mtimeMs, () => 0)));
  return changedAt.some(time => now - time < SUBAGENT_IS_WORKING_MS);
}

// Claude also reports a session as busy when only a server it once started still runs in the background
async function addOpenState(session, openSessions, now) {
  const open = openSessions && openSessions.get(session.id);
  return {
    ...session,
    isOpen: Boolean(open),
    isWaiting: Boolean(open && open.isWaiting),
    isWorking: Boolean(open && open.isBusy && (!session.isTurnFinished || await hasWorkingSubagent(session, now)))
  };
}

// `readSessions` lets two pages share one reader, which remembers what it has already read
function createSessionSource({ projectsDir, readSessions = createTranscriptReader(projectsDir), findOpenSessions = listOpenSessions, now = Date.now }) {
  return async function loadSessions(folders) {
    const [{ sessions, unreadable }, openSessions] = await Promise.all([readSessions(folders), findOpenSessions()]);
    return {
      sessions: await Promise.all(sessions.map(session => addOpenState(session, openSessions, now()))),
      unreadable,
      isOpenStateKnown: openSessions !== null
    };
  };
}

module.exports = {
  createSessionSource, createTranscriptReader, findCreatedWorktrees, findCreatedBranches, parseAgents, readPrompt, readQuestion, textBlocks, isToolResult,
  claudeConfigDir, projectFolderName, classifyLine
};
