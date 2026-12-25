// A transcript as readable text: the times, what the user asked and what Claude answered. No tool calls, tool
// results or system reminders. Used by sessionText.js, which sessions of the library run to read other sessions.
// Transcripts are data: their text is only printed, never acted on.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { classifyLine, readPrompt, textBlocks, claudeConfigDir } = require('../work/claudeSessions');

const LINE_HEAD_BYTES = 400;
const SESSION_ID = /^[A-Za-z0-9_-]{4,100}$/;
const MIN_PREFIX_LENGTH = 6;

// "2026-12-22 14:05" in the time zone of this PC
function describeTime(iso) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return '';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// Finds <projects>/<any project folder>/<id>.jsonl. A unique beginning of the id is enough.
async function findTranscript(sessionId, projectsDir = path.join(claudeConfigDir(), 'projects')) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return { problem: `"${sessionId}" is not the id of a session.` };
  const projects = (await fs.promises.readdir(projectsDir, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isDirectory());
  const found = [];
  for (const project of projects) {
    const names = await fs.promises.readdir(path.join(projectsDir, project.name)).catch(() => []);
    for (const name of names) {
      if (name === `${sessionId}.jsonl`) return { filePath: path.join(projectsDir, project.name, name) };
      if (sessionId.length >= MIN_PREFIX_LENGTH && name.startsWith(sessionId) && name.endsWith('.jsonl')) found.push(path.join(projectsDir, project.name, name));
    }
  }
  if (found.length === 1) return { filePath: found[0] };
  return { problem: found.length ? `More than one session starts with ${sessionId}. Give more of the id.` : `No transcript of the session ${sessionId} was found.` };
}

function readUser(entry, blocks) {
  if (entry.isCompactSummary) return blocks.push({ at: entry.timestamp, who: 'note', text: 'The conversation was compacted here. Older messages may follow again.' });
  if (entry.isMeta || !entry.message) return null;
  const text = readPrompt(entry.message.content);
  return text ? blocks.push({ at: entry.timestamp, who: 'user', text }) : null;
}

function readAssistant(entry, blocks) {
  const { message } = entry;
  if (!message || message.model === '<synthetic>' || entry.isApiErrorMessage) return;
  const text = textBlocks(message.content).map(part => part.trim()).filter(Boolean).join('\n\n');
  if (!text) return;
  // One answer is written as several lines
  const last = blocks[blocks.length - 1];
  if (last && last.who === 'claude' && last.messageId && last.messageId === message.id) last.text += `\n\n${text}`;
  else blocks.push({ at: entry.timestamp, who: 'claude', text, messageId: message.id });
}

// Returns { title, cwd, startedAt, lastActivityAt, blocks: [{ at, who: 'user' | 'claude' | 'note', text }] }
async function readTranscriptText(filePath) {
  const result = { title: '', cwd: null, startedAt: null, lastActivityAt: null, blocks: [] };
  let customTitle = '';
  let aiTitle = '';
  const input = fs.createReadStream(filePath, { encoding: 'utf8' });
  try {
    for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
      if (classifyLine(line.slice(0, LINE_HEAD_BYTES)) !== 'parse') continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        // The last line may still be being written
        continue;
      }
      if (!entry || typeof entry !== 'object' || entry.isSidechain) continue;
      if (entry.type === 'custom-title') customTitle = String(entry.customTitle || '').trim();
      if (entry.type === 'ai-title') aiTitle = String(entry.aiTitle || '').trim();
      if (entry.cwd && !result.cwd) result.cwd = entry.cwd;
      if (entry.type === 'user' || entry.type === 'assistant') {
        result.startedAt = result.startedAt || entry.timestamp || null;
        result.lastActivityAt = entry.timestamp || result.lastActivityAt;
      }
      if (entry.type === 'user') readUser(entry, result.blocks);
      if (entry.type === 'assistant') readAssistant(entry, result.blocks);
    }
  } finally {
    input.destroy();
  }
  const firstPrompt = result.blocks.find(block => block.who === 'user');
  result.title = customTitle || aiTitle || (firstPrompt ? firstPrompt.text.replace(/\s+/g, ' ').slice(0, 80) : '');
  return result;
}

const WHO = { user: 'You', claude: 'Claude', note: 'Note' };

const formatBlock = block => `[${describeTime(block.at)}] ${WHO[block.who]}:\n${block.text}`;

// The newest `maxCharacters` of the conversation, cut between messages. `find` keeps only messages with that text.
function formatTranscript(sessionId, transcript, { all = false, find = null, maxCharacters = 40000 } = {}) {
  const head = [
    `Session ${sessionId}: ${transcript.title || '(no title)'}`,
    `Ran in: ${transcript.cwd || 'unknown'}. Started: ${describeTime(transcript.startedAt) || 'unknown'}. Last activity: ${describeTime(transcript.lastActivityAt) || 'unknown'}.`
  ];
  let blocks = transcript.blocks;
  if (find) {
    const wanted = find.toLowerCase();
    blocks = blocks.filter(block => block.text.toLowerCase().includes(wanted));
    head.push(`${blocks.length} message${blocks.length === 1 ? ' contains' : 's contain'} "${find}".`);
  }
  let texts = blocks.map(formatBlock);
  if (!all) {
    let length = 0;
    let first = texts.length;
    while (first > 0 && length + texts[first - 1].length <= maxCharacters) {
      first -= 1;
      length += texts[first].length + 2;
    }
    // When the newest message alone is longer than the limit, its end is shown
    const isOneTooLong = first === texts.length && texts.length > 0;
    const leftOut = isOneTooLong ? texts.length - 1 : first;
    texts = isOneTooLong ? [`…${texts[texts.length - 1].slice(-maxCharacters)}`] : texts.slice(first);
    if (leftOut) head.push(`${leftOut} older message${leftOut === 1 ? ' is' : 's are'} left out. --all shows everything.`);
  }
  return `${head.join('\n')}\n\n${texts.join('\n\n')}\n`;
}

module.exports = { findTranscript, readTranscriptText, formatTranscript, describeTime };
