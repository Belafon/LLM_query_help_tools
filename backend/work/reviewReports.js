// The parts of the PR review reports about each PR, so that the work pages show them at the PR. A report is
// user_data/reviews/<date>_<time>_pr-review*.md, written by the rules of user_data/review_template.md:
// "##" for a task group with a table that has a "This round" column, "###" for one PR with the PR link in the heading.
const fs = require('fs');
const path = require('path');

const REPORT_NAME = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})_pr-review[\w-]*\.md$/;
// Older reports are about PRs that changed since then, so only the newest ones are read
const REPORTS_TO_READ = 12;
const MAX_PART_LENGTH = 8000;
const IMPORTANT_CHANGES = 'important changes';
// These sections name PRs only in passing
const OTHER_SECTIONS = ['needs you', 'skipped drafts', 'run notes'];

const LINK = /\]\(([^)\s]+)\)/g;
const HEADING = /^(#{1,6})\s+(.*)$/;

/** The PR of a link to a PR, not to one of its threads */
function pullRequestOf(url) {
  if (/discussionId=/.test(url)) return null;
  const match = url.match(/\/pullrequest\/(\d+)/);
  return match ? Number(match[1]) : null;
}

const pullRequestsIn = text => [...new Set([...text.matchAll(LINK)].map(match => pullRequestOf(match[1])).filter(Boolean))];

// "[fix(auth): check the token (#4346)](https://…)" -> "fix(auth): check the token (#4346)"
const titleOf = heading => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

const cellsOf = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
const isTableLine = line => line.trim().startsWith('|');
const isSeparator = line => /^\|?[\s:|-]+\|?$/.test(line.trim());

/** The report's time, from its file name, as the time on this PC */
function timeOf(name) {
  const [, year, month, day, hour, minute] = name.match(REPORT_NAME);
  return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)).toISOString();
}

const shorten = text => (text.length > MAX_PART_LENGTH ? `${text.slice(0, MAX_PART_LENGTH)}\n\n…` : text);

// The lines of a report as blocks: each heading with the lines up to the next heading. Lines in code fences are text.
function toBlocks(text) {
  const blocks = [{ depth: 0, heading: '', lines: [] }];
  let isInFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) isInFence = !isInFence;
    const heading = !isInFence && line.match(HEADING);
    if (heading) blocks.push({ depth: heading[1].length, heading: heading[2].trim(), lines: [] });
    else blocks[blocks.length - 1].lines.push(line);
  }
  return blocks;
}

// The "This round" cell of each PR row in the tables of a task group
function readRoundCells(lines, into) {
  let column = -1;
  for (const line of lines) {
    if (!isTableLine(line)) {
      column = -1;
      continue;
    }
    const cells = cellsOf(line);
    if (column < 0) {
      column = cells.findIndex(cell => cell.toLowerCase() === 'this round');
      continue;
    }
    if (isSeparator(line)) continue;
    const [pullRequestId] = pullRequestsIn(cells[0] || '');
    if (pullRequestId && cells[column] && !into.has(pullRequestId)) into.set(pullRequestId, cells[column]);
  }
}

/**
 * Map of PR id -> { title, summary, markdown, changes } of one report. "markdown" is the PR's "###" part without its
 * heading, "summary" its "This round" cell, else the first line of its part, and "changes" are the items of
 * "Important changes" that link it.
 */
function parseReport(text) {
  const parts = new Map();
  const partOf = id => {
    if (!parts.has(id)) parts.set(id, { title: null, summary: null, markdown: '', changes: [] });
    return parts.get(id);
  };
  const roundCells = new Map();
  const blocks = toBlocks(text);
  let section = '';
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.depth === 1) section = '';
    if (block.depth === 2) {
      section = titleOf(block.heading).toLowerCase();
      if (!OTHER_SECTIONS.includes(section) && section !== IMPORTANT_CHANGES) readRoundCells(block.lines, roundCells);
    }
    if (block.depth !== 3 || OTHER_SECTIONS.includes(section)) continue;
    // A "###" part reaches up to the next heading of level 1 to 3
    const end = blocks.findIndex((other, at) => at > index && other.depth >= 1 && other.depth <= 3);
    const inner = blocks.slice(index, end < 0 ? blocks.length : end);
    const body = inner.map((part, at) => [at ? `${'#'.repeat(part.depth)} ${part.heading}` : null, ...part.lines])
      .flat().filter(line => line !== null).join('\n').trim();
    if (section === IMPORTANT_CHANGES) {
      for (const id of pullRequestsIn([block.heading, body].join('\n'))) partOf(id).changes.push({ title: titleOf(block.heading), markdown: shorten(body) });
      continue;
    }
    const [id] = pullRequestsIn(block.heading);
    if (!id || parts.get(id)?.title) continue;
    Object.assign(partOf(id), { title: titleOf(block.heading), markdown: shorten(body) });
  }
  for (const [id, cell] of roundCells) partOf(id).summary = cell;
  for (const part of parts.values()) {
    if (!part.summary) part.summary = (part.markdown.split('\n').find(line => line.trim() && !line.startsWith('#')) || '').trim() || null;
  }
  // A PR that only an "Important changes" item names has no part of its own in this report
  for (const [id, part] of parts) if (!part.title && !roundCells.has(id)) parts.delete(id);
  return parts;
}

const parsedReports = new Map();

function readReport(folder, name) {
  const file = path.join(folder, name);
  const { mtimeMs } = fs.statSync(file);
  const known = parsedReports.get(file);
  if (known && known.mtimeMs === mtimeMs) return known.parts;
  const parts = parseReport(fs.readFileSync(file, 'utf8'));
  parsedReports.set(file, { mtimeMs, parts });
  return parts;
}

/**
 * The newest part about each PR in the newest reports: { parts: { [pullRequestId]: { file, at, title, summary,
 * markdown, changes } }, problems }. A report that cannot be read is left out and named in "problems".
 */
function readReportParts(reviewsDir) {
  let names;
  try {
    names = fs.readdirSync(reviewsDir).filter(name => REPORT_NAME.test(name)).sort().reverse().slice(0, REPORTS_TO_READ);
  } catch {
    return { parts: {}, problems: [] };
  }
  const parts = {};
  const problems = [];
  for (const name of names) {
    try {
      for (const [id, part] of readReport(reviewsDir, name)) {
        if (!parts[id]) parts[id] = { file: name, at: timeOf(name), ...part };
      }
    } catch {
      problems.push(`The review report ${name} cannot be read.`);
    }
  }
  return { parts, problems };
}

module.exports = { readReportParts, parseReport };
