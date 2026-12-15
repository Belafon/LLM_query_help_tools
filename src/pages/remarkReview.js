// Remark plugin for review reports (see user_data/review_template.md):
// - inline code with a known label (`Fixed`, `Needs you`, ...) becomes a colored badge with a tooltip
// - GitHub alerts (> [!NOTE], > [!WARNING], ...) become callout boxes
// - headings get ids, so the table of contents can link to them
// - every "##" heading and the content under it is wrapped in a <section> card

export const LABELS = {
  'fixed': { color: 'green', meaning: 'The agent changed the code, pushed it to the PR branch and replied in the thread.' },
  'replied': { color: 'blue', meaning: 'The agent replied in the thread without changing code (e.g. not an issue, already done).' },
  'needs you': { color: 'amber', meaning: 'Real problem, but the fix needs your decision. Nothing was pushed or posted.' },
  'ok to resolve': { color: 'teal', meaning: "The author's answer really solves the comment. You can resolve the thread." },
  'not resolved': { color: 'red', meaning: "The author's answer does not solve the comment. The agent posted a reply explaining why." },
  'commented': { color: 'purple', meaning: 'The agent reviewed the PR and posted new comments.' },
  'waiting': { color: 'gray', meaning: 'The thread already has your reply and waits for the reviewer. Skipped.' },
  'nothing to do': { color: 'gray', meaning: 'No rule of this round applied, so nothing was done.' },
  'ok to merge': { color: 'green', meaning: 'Nothing on this PR blocks merging: every active thread is answered and solved.' },
  'blocked': { color: 'red', meaning: 'Do not merge yet: a thread, a merge-order condition or a checklist item is still open (the reason is next to it).' },
  'waiting for author': { color: 'gray', meaning: 'Your comment has no answer from the author yet.' },
  'regression': { color: 'red', meaning: 'Something that worked before this PR is now worse.' },
  'real': { color: 'red', outline: true, meaning: 'The comment points to a real problem.' },
  'partly real': { color: 'amber', outline: true, meaning: 'The comment is right only in part.' },
  'not real': { color: 'gray', outline: true, meaning: 'The comment is not a real problem.' },
  'business change': { color: 'purple', meaning: 'Changes what users see or how data behaves.' },
  'large change': { color: 'indigo', meaning: 'A large or structural code change worth knowing about.' },
  'your pr': { color: 'slate', meaning: 'You are the author of this PR.' },
  'you review': { color: 'slate', meaning: 'You are a (required) reviewer of this PR.' },
};

const ALERTS = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution',
};

const plainText = (node) => {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  return (node.children || []).map(plainText).join('');
};

const slugify = (text) => text
  .toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '') || 'section';

const walk = (node, visit) => {
  visit(node);
  (node.children || []).forEach(child => walk(child, visit));
};

const setData = (node, data) => {
  node.data = { ...node.data, ...data, hProperties: { ...(node.data && node.data.hProperties), ...data.hProperties } };
};

const toBadge = (node) => {
  const key = node.value.trim().toLowerCase();
  const label = LABELS[key];
  if (!label) return;
  const className = ['badge', `badge-${label.color}`];
  if (label.outline) className.push('badge-outline');
  setData(node, { hName: 'span', hProperties: { className, title: label.meaning, dataLabel: key } });
};

// Which label colors a PR (or change) entry in the table of contents: the first one found in this order
export const TOC_LABEL_PRIORITY = [
  'regression', 'blocked', 'not resolved', 'needs you', 'commented', 'fixed', 'ok to merge', 'ok to resolve',
  'replied', 'business change', 'large change', 'waiting for author', 'waiting', 'nothing to do',
];

export const labelColor = (key) => LABELS[key] && LABELS[key].color;

const toCallout = (node) => {
  const paragraph = node.children[0];
  const text = paragraph && paragraph.type === 'paragraph' && paragraph.children[0];
  if (!text || text.type !== 'text') return;
  const match = text.value.match(/^\[!(\w+)\][ \t]*\n?/);
  const kind = match && match[1].toLowerCase();
  if (!kind || !ALERTS[kind]) return;

  text.value = text.value.slice(match[0].length);
  if (!text.value) paragraph.children.shift();
  if (paragraph.children[0] && paragraph.children[0].type === 'break') paragraph.children.shift();
  if (paragraph.children.length === 0) node.children.shift();

  node.children.unshift({
    type: 'paragraph',
    data: { hProperties: { className: ['callout-title'] } },
    children: [{ type: 'text', value: ALERTS[kind] }],
  });
  setData(node, { hName: 'div', hProperties: { className: ['callout', `callout-${kind}`] } });
};

const threadOf = (url) => (url.match(/discussionId=(\d+)/) || [])[1];
const prOf = (url) => (!threadOf(url) && (url.match(/pullrequest\/(\d+)/) || [])[1]) || undefined;

const linksIn = (node) => {
  const links = [];
  walk(node, n => { if (n.type === 'link') links.push(n.url); });
  return links;
};

// Every row / bullet in "Needs you" becomes clickable and jumps to where it is described:
// the "#### <thread id> — ..." block, else the PR section listing that thread, else the PR's section
const addJumpTargets = (nodes) => {
  const headingId = (node) => node.data.hProperties.id;
  const threadTarget = {};
  const prTarget = {};
  const prFallback = {};
  let h2 = null;
  let h3 = null;

  for (const node of nodes) {
    if (node.type === 'heading' && node.depth <= 2) { h2 = node.depth === 2 ? headingId(node) : null; h3 = null; }
    if (h2 === 'needs-you') continue;
    if (node.type === 'heading' && node.depth === 3) {
      h3 = headingId(node);
      for (const pr of linksIn(node).map(prOf).filter(Boolean)) {
        if (!prTarget[pr]) prTarget[pr] = h3;
      }
    } else if (node.type === 'heading' && node.depth === 4) {
      (plainText(node).match(/^[\d\s/,]+/) || [''])[0].match(/\d+/g)?.forEach(t => { threadTarget[t] = headingId(node); });
    } else if (h2 !== 'important-changes' && (h3 || h2)) {
      for (const url of linksIn(node)) {
        const thread = threadOf(url);
        const pr = prOf(url);
        if (thread && h3 && !threadTarget[thread]) threadTarget[thread] = h3;
        if (pr && !prFallback[pr]) prFallback[pr] = h3 || h2;
      }
    }
  }

  const targetFor = (node) => {
    const urls = linksIn(node);
    for (const url of urls) {
      const thread = threadOf(url);
      if (thread && threadTarget[thread]) return threadTarget[thread];
    }
    for (const url of urls) {
      const pr = (url.match(/pullrequest\/(\d+)/) || [])[1];
      if (pr && (prTarget[pr] || prFallback[pr])) return prTarget[pr] || prFallback[pr];
    }
    return null;
  };

  h2 = null;
  for (const node of nodes) {
    if (node.type === 'heading' && node.depth <= 2) h2 = node.depth === 2 ? headingId(node) : null;
    if (h2 !== 'needs-you') continue;
    const items = node.type === 'table' ? node.children.slice(1) : node.type === 'list' ? node.children : [];
    for (const item of items) {
      const target = targetFor(item);
      if (target) {
        // Keep the checklist class of "- [ ]" bullets, hProperties replace it otherwise
        const className = typeof item.checked === 'boolean' ? ['task-list-item', 'jump-row'] : ['jump-row'];
        setData(item, { hProperties: { className, dataJump: target, title: 'Click to see the details' } });
      }
    }
  }
};

export default function remarkReview() {
  return (tree) => {
    const usedSlugs = new Map();
    const uniqueSlug = (text) => {
      const base = slugify(text);
      const count = usedSlugs.get(base) || 0;
      usedSlugs.set(base, count + 1);
      return count ? `${base}-${count}` : base;
    };

    walk(tree, (node) => {
      if (node.type === 'inlineCode') toBadge(node);
      else if (node.type === 'blockquote') toCallout(node);
      else if (node.type === 'heading') setData(node, { hProperties: { id: uniqueSlug(plainText(node)) } });
    });

    addJumpTargets(tree.children);

    // Wrap each "##" heading with everything up to the next "##" (or "#") into a section card
    const children = [];
    let section = null;
    for (const node of tree.children) {
      if (node.type === 'heading' && node.depth <= 2) {
        section = null;
        if (node.depth === 2) {
          section = {
            type: 'reviewSection',
            data: {
              hName: 'section',
              hProperties: { className: ['review-section', `section-${node.data.hProperties.id}`] },
            },
            children: [],
          };
          children.push(section);
        }
      }
      if (section) section.children.push(node);
      else children.push(node);
    }
    tree.children = children;
  };
}
