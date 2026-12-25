/*
 * A small library for the tests: IdentLock › RestApi › Permissions › 4351, and LLM tools. Times are hours before
 * NOW, so that "newest first" can be checked. Paths are Windows and Linux paths on purpose.
 */
export const NOW = Date.parse('2026-12-24T12:00:00Z');
const hoursAgo = hours => new Date(NOW - hours * 3600 * 1000).toISOString();

export const folder = (id, name, parentId = null, extra = {}) => ({
  id, name, parentId, description: '', descriptionBy: 'claude', createdBy: 'claude', references: [], ...extra,
});

export const session = (id, folderId, hours, extra = {}) => ({
  id,
  title: `Session ${id}`,
  about: '',
  folderId,
  cwd: 'C:\\Sources\\RestApi3',
  lastActivityAt: hoursAgo(hours),
  tasks: [],
  pullRequests: [],
  branches: [],
  worktrees: [],
  isOpen: false,
  isWorking: false,
  isWaiting: false,
  ...extra,
});

export const FOLDERS = [
  folder('f_ident', 'IdentLock'),
  folder('f_rest', 'RestApi', 'f_ident', {
    references: [{ id: 'r_work', kind: 'folder', value: 'C:\\Sources\\RestApi3', isWorkFolder: true, addedBy: 'user' }],
  }),
  folder('f_perm', 'Permissions', 'f_rest', { description: 'Who may do what.\nSecond line.' }),
  folder('f_4351', '4351 Cross-workspace job permissions', 'f_perm', {
    references: [
      { id: 'r_task', kind: 'task', value: '4351', addedBy: 'claude' },
      { id: 'r_pr', kind: 'pullRequest', value: '2960', repo: 'RestApi', addedBy: 'claude' },
    ],
  }),
  folder('f_jobs', 'Jobs', 'f_rest'),
  folder('f_task10', 'Task 10', 'f_ident'),
  folder('f_task2', 'task 2', 'f_ident'),
  folder('f_llm', 'LLM query tools', null, { description: 'The cockpit app on /home/me/src/llm-tools' }),
];

export const SESSIONS = [
  session('s1', 'f_4351', 2, { title: 'Issue 4351 cross-workspace', about: 'Finds why job lists miss other cases', tasks: [4351], isWorking: true }),
  session('s2', 'f_4351', 30, { branches: ['fix/job-permissions'] }),
  session('s3', 'f_perm', 5, { isWaiting: true, isOpen: true }),
  session('s4', 'f_jobs', 1),
  session('s5', 'f_llm', 3, { cwd: '/home/me/src/llm-tools', title: 'Sessions page plan' }),
  session('s6', null, 4, { title: 'A ping' }),
  session('s7', 'f_gone', 6, { title: 'Of a deleted folder' }),
];
