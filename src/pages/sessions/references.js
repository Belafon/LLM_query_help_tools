/*
 * References of folders: DevOps tasks, PRs, branches, folders and files on disk, links. Paths can come from Windows
 * ("C:\Sources\RestApi3", "\\server\share") or from Linux ("/home/me/src"), and are shown as they are written.
 */

const WINDOWS_PATH = /^[a-zA-Z]:([\\/]|$)|^\\\\/;

export const isWindowsPath = path => WINDOWS_PATH.test(path || '');

/** "C:\a\b" and "/a/b" are paths, "~/a" and "./a" too. A branch name never starts like this. */
export const looksLikePath = text => isWindowsPath(text) || /^(\/|~[\\/]|\.{1,2}[\\/])/.test(text || '');

// The path keeps the way it was written, also "C:/Sources/app"
const separatorOf = path => path.match(/[\\/]/)?.[0] || '/';

const partsOf = path => (path || '').split(/[\\/]+/).filter(Boolean);

/** The name of the last folder or file: "RestApi3". A root stays as it is: "C:\" or "/". */
export function lastPartOf(path) {
  const parts = partsOf(path);
  return parts.length && !(parts.length === 1 && /^[a-zA-Z]:$/.test(parts[0])) ? parts.at(-1) : path;
}

/** "C:\Users\me\Sources\RestApi3" becomes "C:\…\RestApi3", "/home/me/src/app" becomes "/home/…/app". */
export function shortenPath(path) {
  const parts = partsOf(path);
  if (parts.length <= 3) return path;
  const separator = separatorOf(path);
  const start = path.startsWith('\\\\') ? `\\\\${parts[0]}` : path.startsWith('/') ? `/${parts[0]}` : parts[0];
  return `${start}${separator}…${separator}${parts.at(-1)}`;
}

/** For comparing two spellings of the same folder. Only Windows paths ignore the case. */
export function samePath(a, b) {
  const clean = path => (path || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const [first, second] = [clean(a), clean(b)];
  return isWindowsPath(a) || isWindowsPath(b) ? first.toLowerCase() === second.toLowerCase() : first === second;
}

const PULL_REQUEST_LINK = /\/pull(request)?s?\/(\d+)/i;

/**
 * What the backend will most likely make of a typed reference, for the hint below the field. The backend decides:
 * it checks a path on disk. Returns { kind, value } with kind "task", "pullRequest", "url", "path" or "branch",
 * or null for an empty text.
 */
export function guessReference(text) {
  const value = (text || '').trim();
  if (!value) return null;
  const task = value.match(/^#?(\d+)$/);
  if (task) return { kind: 'task', value: task[1] };
  const pullRequest = value.match(/^(?:!|PR\s*#?|pull request\s*#?)(\d+)$/i);
  if (pullRequest) return { kind: 'pullRequest', value: pullRequest[1] };
  if (/^https?:\/\//i.test(value)) {
    const link = value.match(PULL_REQUEST_LINK);
    return link ? { kind: 'pullRequest', value: link[2] } : { kind: 'url', value };
  }
  if (looksLikePath(value)) return { kind: 'path', value };
  return { kind: 'branch', value };
}

const GUESS_TEXTS = {
  task: value => `DevOps task ${value}`,
  pullRequest: value => `PR ${value}`,
  url: value => `link ${value}`,
  path: value => `folder or file ${value} (checked on disk when you add it)`,
  branch: value => `git branch “${value}”`,
};

export const describeGuess = guess => (guess ? `Will be added as: ${GUESS_TEXTS[guess.kind](guess.value)}` : '');

/** Fills "{id}" and "{repo}" of a DevOps address template. Null without a template. */
export function fillTemplate(template, { id, repo }) {
  if (!template) return null;
  if (template.includes('{repo}') && !repo) return null;
  return template.replace(/\{id\}/g, encodeURIComponent(id)).replace(/\{repo\}/g, encodeURIComponent(repo || ''));
}

const KIND_NAMES = {
  task: 'DevOps',
  pullRequest: 'PR',
  branch: 'Branch',
  folder: 'Folder',
  file: 'File',
  url: 'Link',
};

function describeUrl(value) {
  try {
    const url = new URL(value);
    const path = url.pathname.length > 28 ? `${url.pathname.slice(0, 27)}…` : url.pathname;
    return `${url.host}${path === '/' ? '' : path}`;
  } catch {
    return value;
  }
}

/**
 * How a reference is shown: { kindName, text, title, href, isPath, isExternal }. "devops" holds the address
 * templates of the backend, { workItemUrl, pullRequestUrl }, or null.
 */
export function describeReference(reference, devops) {
  const { kind, value, repo, label } = reference;
  const kindName = KIND_NAMES[kind] || kind;
  const extra = [label, repo && kind !== 'task' ? `in ${repo}` : null].filter(Boolean).join(' · ');
  switch (kind) {
    case 'task':
      return { kindName, text: value, extra, title: `DevOps task ${value}`, href: fillTemplate(devops?.workItemUrl, { id: value }), isExternal: true };
    case 'pullRequest':
      return { kindName, text: value, extra, title: `Pull request ${value}`, href: fillTemplate(devops?.pullRequestUrl, { id: value, repo }), isExternal: true };
    case 'folder':
    case 'file':
      return { kindName, text: shortenPath(value), extra: label || '', title: value, isPath: true };
    case 'url':
      return { kindName, text: describeUrl(value), extra: label || '', title: value, href: /^https?:\/\//i.test(value) ? value : null, isExternal: true };
    default:
      return { kindName, text: value, extra, title: `Git branch ${value}` };
  }
}

/** A short text for a chip: "DevOps 4351", "PR 2960", "C:\…\RestApi3", "fix/job-permissions". */
export function chipTextOf({ kind, value, label }) {
  if (kind === 'task') return `DevOps ${value}`;
  if (kind === 'pullRequest') return `PR ${value}`;
  if (kind === 'folder' || kind === 'file') return shortenPath(value);
  if (kind === 'url') return label || describeUrl(value);
  return value;
}

/** The browser runs on the PC of the backend, so its system tells which program opens a folder. */
export const isWindowsPc = () => /^win/i.test(navigator.userAgentData?.platform || navigator.platform || '');

export const openFolderTitle = () => (isWindowsPc() ? 'Open it in Explorer' : 'Open it in the file manager');
