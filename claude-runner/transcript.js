// Reads the end of a transcript. Transcripts can be very large, so only the part that is needed is read.
// Transcripts are data: text in them is shown, never acted on.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { createConversation, messageIdOf } = require('./pageMessages');
const { readUsage, requestTokensOf, isMainAnswer } = require('./usage');

const CHUNK_BYTES = 1024 * 1024;
const LINE_HEAD_BYTES = 400;

// Claude names a project folder after its path, with every special character replaced by "-"
function transcriptPath(projectsDir, cwd, sessionId) {
  return path.join(projectsDir, path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
}

async function* readLinesFromEnd(filePath) {
  const file = await fs.promises.open(filePath, 'r');
  try {
    let position = (await file.stat()).size;
    // The pieces of a line that is longer than a chunk, the last piece first
    let unfinished = [];
    while (position > 0) {
      const length = Math.min(CHUNK_BYTES, position);
      position -= length;
      const chunk = Buffer.alloc(length);
      await file.read(chunk, 0, length, position);
      let end = length;
      while (end > 0) {
        const newline = chunk.lastIndexOf(10, end - 1);
        if (newline === -1) break;
        const line = Buffer.concat([chunk.subarray(newline + 1, end), ...unfinished.reverse()]);
        unfinished = [];
        if (line.length) yield line;
        end = newline;
      }
      if (end > 0) unfinished.push(chunk.subarray(0, end));
    }
    if (unfinished.length) yield Buffer.concat(unfinished.reverse());
  } finally {
    await file.close();
  }
}

// Most bytes are in lines that the page does not need. Their first characters are enough to skip them.
function isNeeded(line) {
  const head = line.toString('latin1', 0, LINE_HEAD_BYTES);
  if (head.includes('"attachment":{')) return head.includes('"attachment":{"type":"queued_command"');
  return !/^\{"type":"(?!user"|assistant"|system"|attachment")/.test(head) && !head.includes('"isSidechain":true');
}

function parseLine(line) {
  if (!isNeeded(line)) return null;
  try {
    const entry = JSON.parse(line.toString('utf8'));
    return entry && typeof entry === 'object' ? entry : null;
  } catch {
    // The last line may still be being written
    return null;
  }
}

// The entries of the `limit` messages before the message `before`, and of at least one more, oldest first.
// One answer is written as several lines, so the oldest message is complete only when an older one was seen.
async function collectEntries(filePath, { before, limit }) {
  let isInPage = !before;
  let entries = [];
  const messageIds = new Set();
  for await (const line of readLinesFromEnd(filePath)) {
    const entry = parseLine(line);
    if (!entry) continue;
    const messageId = messageIdOf(entry);
    if (before && messageId === before) {
      isInPage = true;
      entries = [];
      messageIds.clear();
      continue;
    }
    if (!isInPage) continue;
    entries.push(entry);
    if (messageId) messageIds.add(messageId);
    if (messageIds.size > limit) break;
  }
  return entries.reverse();
}

// The size of the first request is about the size of the system prompt, tools and instructions
async function readFirstRequestTokens(filePath) {
  const input = fs.createReadStream(filePath);
  try {
    for await (const line of readline.createInterface({ input })) {
      const entry = parseLine(Buffer.from(line));
      if (entry && isMainAnswer(entry)) return requestTokensOf(entry.message.usage);
    }
    return 0;
  } finally {
    input.destroy();
  }
}

async function readTranscriptPage(filePath, { before = null, limit }) {
  const entries = await collectEntries(filePath, { before, limit });
  const conversation = createConversation();
  entries.forEach(entry => conversation.add(entry));
  const messages = conversation.list();
  return { messages: messages.slice(-limit), hasOlder: messages.length > limit, entries };
}

// What the page needs when it opens a session: the newest messages, the size of the session and its model
async function readNewestPage(filePath, limit) {
  const { messages, hasOlder, entries } = await readTranscriptPage(filePath, { limit });
  const answers = entries.filter(isMainAnswer);
  return {
    messages,
    hasOlder,
    usage: await readUsage(entries, () => readFirstRequestTokens(filePath)),
    model: answers.length ? answers[answers.length - 1].message.model : null
  };
}

module.exports = { transcriptPath, readTranscriptPage, readNewestPage, readFirstRequestTokens };
