// The comment threads of a PR as people wrote them, for the Reviews page and for the user's own PRs. Pure.

const RESOLUTIONS = { fixed: 'Fixed', closed: 'Closed', wontFix: 'Won’t fix', byDesign: 'By design' };
const FIRST_LINE_LENGTH = 160;

const list = value => (Array.isArray(value) ? value : []);
const firstName = name => String(name || '').trim().split(/\s+/)[0] || 'Someone';
const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

const textComments = thread => list(thread.comments).filter(comment => !comment.isDeleted && comment.commentType === 'text');

// Votes, reviewer changes and pushes are threads, too, but nobody wrote them
const isHumanThread = thread => !thread.isDeleted && !(thread.properties && thread.properties.CodeReviewThreadType) && textComments(thread).length > 0;

const humanThreads = pullRequest => list(pullRequest.threads).filter(isHumanThread);

const isResolved = thread => Object.hasOwn(RESOLUTIONS, thread.status);
const resolutionOf = thread => (isResolved(thread) ? RESOLUTIONS[thread.status] : null);

function fileOf(thread) {
  const context = thread.threadContext;
  if (!context || !context.filePath) return null;
  const start = context.rightFileStart || context.leftFileStart;
  return { path: context.filePath.split('/').filter(Boolean).slice(-2).join('/'), fullPath: context.filePath, line: start ? start.line : null };
}

// Without the bold and code marks of markdown, which the pages show as plain text
const firstLineOf = comment =>
  shorten(String(comment.content || '').trim().split('\n')[0].replace(/\*\*|__|`/g, '').replace(/^[\s>#-]+/, ''), FIRST_LINE_LENGTH);

const threadUrl = (pullRequestUrl, id) => `${pullRequestUrl}?_a=overview&discussionId=${id}`;

// A review comment can be long, and the pages ask for every thread each minute
const COMMENT_LENGTH = 6000;

/** The whole conversation of a thread, for the page that opens it. "comments" are the ones of textComments. */
const toCommentViews = comments => comments.map(comment => ({
  id: comment.id,
  by: firstName(comment.author.displayName),
  at: comment.publishedDate || null,
  text: shorten(String(comment.content || '').trim(), COMMENT_LENGTH)
}));

// Open threads first, the newest answer first inside each part
const byOpenThenNewest = (a, b) => Number(a.isResolved) - Number(b.isResolved) || String(b.lastAt).localeCompare(String(a.lastAt));

module.exports = {
  firstName, shorten, textComments, humanThreads, isResolved, resolutionOf, fileOf, firstLineOf, threadUrl, toCommentViews, byOpenThenNewest
};
