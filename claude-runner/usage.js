// How large a session is and how long its cache stays warm, by the same rules as the desktop page
const MINUTE_MS = 60 * 1000;

function requestTokensOf(usage) {
  return (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
}

const isMainAnswer = entry => entry.type === 'assistant' && !entry.isSidechain && !entry.isApiErrorMessage
  && Boolean(entry.message && entry.message.usage) && entry.message.model !== '<synthetic>';

// Null when this answer wrote nothing to the cache
function cacheMinutesOf(usage) {
  const { ephemeral_1h_input_tokens: hour = 0, ephemeral_5m_input_tokens: fiveMinutes = 0 } = usage.cache_creation || {};
  if (!hour && !fiveMinutes) return null;
  return hour >= fiveMinutes ? 60 : 5;
}

// The lifetime starts with the request, not with the end of the answer
function toUsage(usage, requestStartedAt, cacheMinutes) {
  return {
    tokens: requestTokensOf(usage) + (usage.output_tokens || 0),
    cacheWarmUntil: cacheMinutes && requestStartedAt ? new Date(Date.parse(requestStartedAt) + cacheMinutes * MINUTE_MS).toISOString() : null
  };
}

// After a compaction the size is an estimate until the next answer: the summary plus what every request contains
const toCompactedUsage = (summaryTokens, firstRequestTokens) => ({ tokens: (summaryTokens || 0) + firstRequestTokens, cacheWarmUntil: null });

// `entries` are lines of a transcript, oldest first. Returns null when no answer is among them.
async function readUsage(entries, readFirstRequestTokens) {
  let newest = null;
  let cacheMinutes = null;
  let previousAt = null;
  let compaction = null;
  for (const entry of entries) {
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      compaction = entry;
    } else if (isMainAnswer(entry) && !(compaction && entry.timestamp < compaction.timestamp)) {
      const isSameAnswer = newest && newest.id === entry.message.id;
      newest = { id: entry.message.id, usage: entry.message.usage, startedAt: isSameAnswer ? newest.startedAt : previousAt || entry.timestamp };
      cacheMinutes = cacheMinutesOf(entry.message.usage) || cacheMinutes;
      compaction = null;
    }
    if (entry.message && !entry.isSidechain && entry.timestamp) previousAt = entry.timestamp;
  }
  if (compaction) return toCompactedUsage((compaction.compactMetadata || {}).postTokens, await readFirstRequestTokens());
  return newest && toUsage(newest.usage, newest.startedAt, cacheMinutes);
}

module.exports = { readUsage, toUsage, toCompactedUsage, cacheMinutesOf, requestTokensOf, isMainAnswer };
