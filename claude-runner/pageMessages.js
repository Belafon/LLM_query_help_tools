// Turns lines of a transcript and live messages of the SDK into the messages that the page shows.
// Both have nearly the same shape, and one converter makes a reloaded chat look the same as a live one.
const { readPrompt } = require('../backend/work/claudeSessions');

const MAX_TOOL_TEXT = 4000;
const MAX_TITLE = 120;

const COMPACTION_TEXT = 'The conversation was shortened to a summary here. Claude no longer sees the older messages word for word.';
const STOPPED_TEXT = 'You stopped Claude here.';
const TERMINAL_COLOURS = /\u001b\[[0-9;]*m/g;

// ---------- texts ----------

const cutTo = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

const blocksOf = content => (Array.isArray(content) ? content.filter(block => block && typeof block === 'object') : []);

function readCommandName(content) {
  const text = typeof content === 'string' ? content : blocksOf(content).map(block => block.text || '').join('\n');
  return (text.match(/<command-name>\s*(\S+?)\s*<\/command-name>/) || [])[1] || '';
}

function readResultText(content) {
  const text = typeof content === 'string' ? content : blocksOf(content)
    .map(block => (block.type === 'image' ? '[Image]' : block.text || ''))
    .filter(Boolean)
    .join('\n');
  return text
    .replace(/<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g, '')
    .replace(TERMINAL_COLOURS, '')
    .replace(/<\/?(tool_use_error|local-command-stdout|local-command-stderr)>/g, '')
    .trim();
}

function formatField([name, value]) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.includes('\n') ? `${name}:\n${text}` : `${name}: ${text}`;
}

function formatToolInput(input) {
  if (typeof input.command === 'string') return input.command;
  return Object.entries(input).filter(([, value]) => value !== undefined).map(formatField).join('\n');
}

function describeTool(name, input) {
  const firstQuestion = blocksOf(input.questions).map(question => question.question)[0];
  const subject = [input.description, input.file_path, input.notebook_path, input.pattern, input.query, input.url, input.skill, firstQuestion, input.command]
    .find(value => typeof value === 'string' && value.trim());
  return cutTo((subject || name).trim().replace(/\s+/g, ' '), MAX_TITLE);
}

// ---------- one conversation ----------

// Claude's own notes to itself and everything that its subagents did
function isHidden(entry) {
  return Boolean(entry.isSidechain || entry.parent_tool_use_id || entry.isMeta || entry.isSynthetic || entry.isCompactSummary);
}

const isQueuedPrompt = ({ type, attachment }) => type === 'attachment' && attachment.type === 'queued_command'
  && attachment.commandMode === 'prompt' && !attachment.isMeta && (!attachment.origin || attachment.origin.kind === 'human');

// Errors and the output of commands such as /cost. They do not come from the model.
const isWrittenByClaudeCode = entry => entry.message.model === '<synthetic>' || Boolean(entry.isApiErrorMessage);

const isShownBlock = block => block.type === 'tool_use' || (block.type === 'text' && Boolean(block.text.trim()));

function readPromptTexts(content) {
  const images = blocksOf(content).filter(block => block.type === 'image').map(() => '[Image]');
  return [readPrompt(content) || readCommandName(content), ...images].filter(Boolean);
}

function readNotice(entry) {
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') return COMPACTION_TEXT;
  if (entry.type === 'system' && entry.subtype === 'local_command') return readCommandName(entry.content || '') ? '' : readResultText(entry.content || '');
  if (!entry.message) return '';
  if (entry.type === 'assistant' && isWrittenByClaudeCode(entry)) {
    const text = readResultText(entry.message.content);
    return text === 'No response requested.' ? '' : text;
  }
  const isStop = entry.type === 'user' && readResultText(entry.message.content).startsWith('[Request interrupted by user');
  return isStop ? STOPPED_TEXT : '';
}

// The id of the page's message that an entry creates or extends, or null when the page does not show the entry
function messageIdOf(entry) {
  if (isHidden(entry)) return null;
  if (readNotice(entry)) return entry.uuid;
  if (isQueuedPrompt(entry)) return entry.attachment.source_uuid || entry.uuid;
  if (!entry.message) return null;
  if (entry.type === 'assistant') return !isWrittenByClaudeCode(entry) && blocksOf(entry.message.content).some(isShownBlock) ? entry.message.id : null;
  const isPrompt = entry.type === 'user' && !hasToolResult(entry) && readPromptTexts(entry.message.content).length > 0;
  return isPrompt ? entry.uuid : null;
}

const hasToolResult = entry => blocksOf(entry.message.content).some(block => block.type === 'tool_result');

function toToolPart({ id, name, input }, isRunning) {
  const text = formatToolInput(input || {});
  return {
    type: 'tool', toolUseId: id, name, title: describeTool(name, input || {}),
    input: cutTo(text, MAX_TOOL_TEXT), result: '', isShortened: text.length > MAX_TOOL_TEXT, isError: false, isRunning
  };
}

// `isLive`: tools without a result are still running. In a transcript they were stopped.
function createConversation({ isLive = false } = {}) {
  const messages = new Map();
  const toolMessages = new Map();
  let streamedPart = null;
  let compactedAt = null;

  function findOrCreate(id, role, at) {
    if (!messages.has(id)) messages.set(id, { id, role, at: at || new Date().toISOString(), parts: [] });
    return messages.get(id);
  }

  const findToolPart = toolUseId => toolMessages.get(toolUseId).parts.find(part => part.toolUseId === toolUseId);

  function addTexts(id, role, at, texts) {
    if (messages.has(id)) return [];
    const message = findOrCreate(id, role, at);
    message.parts = texts.map(text => ({ type: 'text', text }));
    return [message];
  }

  function addToolResults(entry) {
    return blocksOf(entry.message.content)
      .filter(block => block.type === 'tool_result' && toolMessages.has(block.tool_use_id))
      .map(block => {
        const part = findToolPart(block.tool_use_id);
        const text = readResultText(block.content);
        Object.assign(part, {
          result: cutTo(text, MAX_TOOL_TEXT), isError: Boolean(block.is_error), isRunning: false,
          isShortened: part.isShortened || text.length > MAX_TOOL_TEXT
        });
        return toolMessages.get(block.tool_use_id);
      });
  }

  function addAnswer(entry) {
    const { id, content } = entry.message;
    const message = findOrCreate(id, 'claude', entry.timestamp);
    for (const block of blocksOf(content).filter(isShownBlock)) {
      if (block.type === 'text' && streamedPart && streamedPart.messageId === id) streamedPart.part.text = block.text;
      else if (block.type === 'text') message.parts.push({ type: 'text', text: block.text });
      else if (!toolMessages.has(block.id)) {
        message.parts.push(toToolPart(block, isLive));
        toolMessages.set(block.id, message);
      }
      streamedPart = null;
    }
    return [message];
  }

  // Returns the messages that are new or changed
  function add(entry) {
    if (isHidden(entry)) return [];
    // A compaction writes the newest older messages again
    if (compactedAt && entry.timestamp && entry.timestamp < compactedAt) return [];
    if (entry.subtype === 'compact_boundary') compactedAt = entry.timestamp || null;

    if (entry.type === 'user' && entry.message && hasToolResult(entry)) return addToolResults(entry);
    const id = messageIdOf(entry);
    if (!id) return [];
    const notice = readNotice(entry);
    if (notice) return addTexts(id, 'notice', entry.timestamp, [notice]);
    if (entry.type === 'assistant') return addAnswer(entry);
    const content = entry.type === 'attachment' ? entry.attachment.prompt : entry.message.content;
    return addTexts(id, 'user', entry.timestamp, readPromptTexts(content));
  }

  // The text of an answer while it is being written. The complete block replaces it later.
  function appendText(messageId, text) {
    const message = findOrCreate(messageId, 'claude');
    if (!streamedPart || streamedPart.messageId !== messageId) {
      streamedPart = { messageId, part: { type: 'text', text: '' } };
      message.parts.push(streamedPart.part);
    }
    streamedPart.part.text += text;
    return { messageId, partIndex: message.parts.indexOf(streamedPart.part), text };
  }

  // After a turn nothing runs any more. Returns the changed messages.
  function endTurn() {
    streamedPart = null;
    return [...new Set(toolMessages.values())].filter(message => {
      const running = message.parts.filter(part => part.isRunning);
      running.forEach(part => { part.isRunning = false; });
      return running.length > 0;
    });
  }

  function keepNewest(count) {
    for (const [id, message] of messages) {
      if (messages.size <= count) return;
      messages.delete(id);
      message.parts.forEach(part => toolMessages.delete(part.toolUseId));
    }
  }

  return { add, appendText, endTurn, keepNewest, list: () => [...messages.values()] };
}

// Claude writes the transcript a little later than it sends messages, so the newest ones are only known live,
// and the ones in `waitingPrompts` (a map by id) not at all until Claude reads them.
function mergeLiveMessages(fromTranscript, live, waitingPrompts = new Map()) {
  const merged = new Map(fromTranscript.map(message => [message.id, message]));
  const newestAt = fromTranscript.length ? fromTranscript[fromTranscript.length - 1].at : '';
  live
    .filter(({ id, at }) => merged.has(id) || waitingPrompts.has(id) || at > newestAt)
    .forEach(message => merged.set(message.id, message));
  return [...merged.values()];
}

module.exports = { createConversation, mergeLiveMessages, messageIdOf, describeTool, formatToolInput, cutTo };
