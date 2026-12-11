import { countOf } from './workTexts';

const ONLY_IN_THIS_COPY = 'This is only in this copy.';

/**
 * The backend describes what it found with the words of git. "explain" adds what that means for somebody who does not
 * know git well. "although" is for the tick "Delete it although …" and gets the number at the start of the finding.
 * The first rule that fits counts.
 */
const FINDING_RULES = [
  {
    pattern: /^(\d+) changed files? that git was told to skip/,
    explain: 'Git does not show these changes, and they are only in this copy.',
    although: count => `${countOf(count, 'changed file is', 'changed files are')} not saved in git`,
  },
  {
    pattern: /^(\d+) changed files?/,
    explain: 'These changes are only in this copy.',
    although: count => `${countOf(count, 'changed file is', 'changed files are')} not saved in git`,
  },
  {
    pattern: /^(\d+) files? (?:not in git|that git does not know)/,
    explain: ONLY_IN_THIS_COPY,
    although: count => `${countOf(count, 'file is', 'files are')} not in git`,
  },
  {
    pattern: /^(\d+) files? that git ignores/,
    explain: `Git never saves such files, for example local settings. ${ONLY_IN_THIS_COPY}`,
    although: count => `${countOf(count, 'file is', 'files are')} not in git`,
  },
  {
    pattern: /^Plans and reviews of this task: (\d+) files?/,
    explain: 'They are only in this folder.',
    although: count => `${countOf(count, 'file with plans or reviews is', 'files with plans or reviews are')} not in git`,
  },
  {
    pattern: /^(\d+) commits? not found on the server/,
    explain: 'A commit is a saved step of the work. This work is only on this PC.',
    although: count => `${countOf(count, 'commit is', 'commits are')} only on this PC`,
  },
  {
    pattern: /^(\d+) older commits? only in the history of this copy/,
    explain: 'These are saved steps that no branch here has any more, for example after a rebase or when a commit was replaced. Often the server has a newer version of the same work.',
    although: count => `${countOf(count, 'older commit is', 'older commits are')} only in this copy`,
  },
  { pattern: /^\d+ stash(?:es)? made here/, explain: 'A stash is a set of changes that was put aside. It is not deleted.' },
  {
    pattern: /^(\d+) stash(?:es)?/,
    explain: 'A stash is a set of changes that was put aside. It is deleted together with this copy.',
    although: count => `${countOf(count, 'stash is', 'stashes are')} only in this copy`,
  },
  { pattern: /^\d+ links? that (?:is|are) in git/, explain: 'Only the link is deleted, not the files that it points to.' },
  { pattern: /^An? .+ is not finished/, explain: `Git stopped in the middle of it. ${ONLY_IN_THIS_COPY}` },
  { pattern: /^Other folders use files in it/, explain: 'These files will be missing there.' },
  { pattern: /^An open Claude session worked here/, explain: 'It may still need these files.' },
  { pattern: /^A stopped background session of Claude/, explain: 'You cannot continue it without this folder.' },
  { pattern: /^It also belongs to /, explain: 'The work on that task may still need it.' },
  // Reasons why something cannot be deleted
  { pattern: /^It is checked out in /, explain: 'That folder uses this branch now, so git does not delete it.' },
  {
    pattern: /^The copy is locked/,
    explain: 'Somebody protected it on purpose. The command “git worktree unlock” removes the protection.',
  },
  { pattern: /^An open Claude session has its folder here/, explain: 'End that session first.' },
  { pattern: /^A running program uses it/, explain: 'Close that program first.' },
  {
    pattern: /^Other repo copies were made from its submodule/,
    explain: 'A submodule is a repo inside of another repo. Delete those copies first.',
  },
  { pattern: /^PR \d+ of this branch is still open/, explain: 'Complete or abandon the PR first.' },
  { pattern: /^(?:Claude|Windows) did not say/, explain: 'So it is not safe to delete this now.' },
];

const findRule = finding => FINDING_RULES.find(({ pattern }) => pattern.test(finding));

export const asSentence = text => text.replace(/[.\s]*$/, '.');

export const explainFinding = finding => findRule(finding)?.explain || '';

const MAX_REASONS_IN_LABEL = 2;

/** The label of the extra tick for an item that cannot be deleted without a loss. */
export function describeConfirmation(findings) {
  const reasons = findings.map(finding => {
    const rule = findRule(finding);
    return rule?.although?.(Number(finding.match(rule.pattern)[1]));
  });
  if (reasons.length <= MAX_REASONS_IN_LABEL && reasons.every(Boolean)) {
    return `Delete it although ${[...new Set(reasons)].join(' and ')}`;
  }
  return findings.length === 1
    ? 'Delete it anyway, I read the warning above'
    : `Delete it anyway, I read the ${findings.length} warnings above`;
}

const KINDS = [
  { kind: 'copy', singular: 'copy', plural: 'copies' },
  { kind: 'folder', singular: 'folder with plans', plural: 'folders with plans' },
  { kind: 'branch', singular: 'local branch', plural: 'local branches' },
];

/** "3 copies, 1 folder with plans and 2 local branches" */
export function describeCounts(items) {
  const parts = KINDS
    .map(({ kind, singular, plural }) => [items.filter(item => item.kind === kind).length, singular, plural])
    .filter(([count]) => count > 0)
    .map(([count, singular, plural]) => countOf(count, singular, plural));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join('');
}

/** "name" is for the first line, "place" for the second one. */
export function describeItem({ kind, repo, path, branch }) {
  if (kind === 'copy') return { name: `Copy of ${repo}`, place: `${path}${branch ? `, branch ${branch}` : ', without a branch'}` };
  if (kind === 'branch') return { name: `Branch ${branch}`, place: `of ${repo} in ${path}` };
  return { name: 'Folder with plans and reviews', place: path };
}

const MEGABYTE = 1024 ** 2;

export function describeSize(bytes) {
  if (bytes === 0) return 'No files';
  if (bytes < MEGABYTE) return 'Less than 1 MB';
  const megabytes = bytes / MEGABYTE;
  return megabytes < 1000 ? `${Math.round(megabytes)} MB` : `${(megabytes / 1024).toFixed(1)} GB`;
}
