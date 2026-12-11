import { countOf } from '../workTexts';

export const MODES = [
  {
    id: 'default',
    name: 'Ask first',
    explanation: 'Claude asks you before it changes a file or runs a command, unless your settings already allow it.',
  },
  {
    id: 'acceptEdits',
    name: 'Change files freely',
    explanation: 'Claude changes files in its folders without asking, and asks before it runs most commands.',
  },
  {
    id: 'plan',
    name: 'Plan only',
    explanation: 'Claude only reads files and writes a plan. It changes nothing until you approve the plan.',
  },
  {
    id: 'auto',
    name: 'Work without asking',
    explanation: 'Claude decides alone. A safety check blocks risky actions or asks you about them.',
  },
];

export const nameOfMode = mode => MODES.find(({ id }) => id === mode)?.name || mode;

// ---------- State of the session ----------

const WAITING_FOR = {
  permission: 'Claude waits for your permission',
  question: 'Claude waits for your answer',
  plan: 'Claude waits for your decision about its plan',
};

/** Returns { kind, text } for a state that needs a label, otherwise null. */
export function describeState({ state, waitingFor, queued }) {
  const waitingPrompts = queued ? `. ${countOf(queued, 'more prompt waits', 'more prompts wait')} for it` : '';
  if (state === 'waitingForYou') return { kind: 'you', text: WAITING_FOR[waitingFor] || WAITING_FOR.question };
  if (state === 'starting') return { kind: 'working', text: 'Claude is starting' };
  if (state === 'working') return { kind: 'working', text: `Claude is working${waitingPrompts}` };
  return null;
}

export const isBusy = session => ['starting', 'working', 'waitingForYou'].includes(session?.state);

const LARGE_SESSION_TOKENS = 20000;

/** The number of tokens when the next prompt sends a large conversation again without the cache, otherwise 0. */
export function coldTokensOf({ tokens, warmUntil }) {
  const isWarm = Date.parse(warmUntil) > Date.now();
  return !isWarm && tokens > LARGE_SESSION_TOKENS ? tokens : 0;
}

// ---------- Tools ----------

const isCommand = name => name === 'Bash' || name === 'PowerShell';

const TOOL_LABELS = {
  Bash: 'Command',
  PowerShell: 'Command',
  Read: 'Read',
  Edit: 'Changed',
  Write: 'Wrote',
  NotebookEdit: 'Changed',
  Grep: 'Searched for',
  Glob: 'Looked for files',
  WebFetch: 'Read web page',
  WebSearch: 'Searched the web',
  Agent: 'Helper agent',
  Task: 'Helper agent',
  Skill: 'Skill',
  AskUserQuestion: 'Asked you',
  ExitPlanMode: 'Plan for you',
};

const FILE_TOOLS = ['Read', 'Edit', 'Write', 'NotebookEdit'];

/** "mcp__calendar__list_events" becomes "list_events of calendar". */
function describeToolName(name) {
  const [, server, tool] = name.match(/^mcp__(.+?)__(.+)$/) || [];
  return server ? `${tool} of ${server}` : name;
}

/** "C:/app/src/pages/Chat.js" becomes "pages/Chat.js", so that a narrow line still shows the file name. */
const shortenPath = path => path.split(/[\\/]/).filter(Boolean).slice(-2).join('/');

/** Returns the two parts of a tool line: { label: 'Changed', title: 'pages/Chat.js' }. */
export function describeTool({ name, title }) {
  const label = TOOL_LABELS[name] || describeToolName(name);
  if (title === name) return { label, title: '' };
  return { label, title: FILE_TOOLS.includes(name) ? shortenPath(title) : title };
}

export const describeToolDetails = name => (
  isCommand(name) ? { input: 'Command', result: 'Output' } : { input: 'What Claude asked for', result: 'What came back' }
);

// ---------- Permissions ----------

const PERMISSIONS = {
  command: { question: 'Claude wants to run this command', allow: 'Allow this command once' },
  change: { question: 'Claude wants to change this file', allow: 'Allow this change once' },
  read: { question: 'Claude wants to read this', allow: 'Allow reading this once' },
  page: { question: 'Claude wants to open this web page', allow: 'Allow this web page once' },
  search: { question: 'Claude wants to search the web', allow: 'Allow this web search once' },
};

const PERMISSION_OF_TOOL = {
  Bash: 'command',
  PowerShell: 'command',
  Edit: 'change',
  Write: 'change',
  NotebookEdit: 'change',
  Read: 'read',
  Grep: 'read',
  Glob: 'read',
  WebFetch: 'page',
  WebSearch: 'search',
};

export const describePermission = name => PERMISSIONS[PERMISSION_OF_TOOL[name]] || {
  question: `Claude wants to use the tool ${describeToolName(name)}`,
  allow: 'Allow this action once',
};

/**
 * Says what "Always allow" would allow. "Bash(npm test:*) (saved for this folder)" becomes
 * "Commands that start with "npm test" (saved for this folder)". Rules that are not known stay as they are.
 */
export function describeRule(rule) {
  const [, text, scope] = rule.match(/^([\s\S]*) (\([^()]*\))$/) || [null, rule, ''];
  const withScope = words => [words, scope].filter(Boolean).join(' ');

  const mode = text.match(/^Mode (\w+)$/);
  if (mode) return withScope(`Everything that the mode "${nameOfMode(mode[1])}" allows`);
  const command = text.match(/^(?:Bash|PowerShell)\(([\s\S]+)\)$/);
  if (!command) return rule;
  const start = command[1].match(/^([\s\S]*?)(?::| )\*$/);
  if (start && !start[1].includes('*')) return withScope(`Commands that start with "${start[1]}"`);
  return command[1].includes('*') ? rule : withScope(`Exactly the command "${command[1]}"`);
}
