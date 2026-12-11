// Helper for the tests of the clean-up: real git repos in a temporary folder, with a "server" that is only a folder too.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createCleanup } = require('./cleanup');

const ME = 'me-id';
// Drive C: is small, so the repos are made next to the other copies when there is such a folder
const TEST_FOLDER = fs.existsSync('H:/wt') ? 'H:/wt/cleanup-test' : path.join(os.tmpdir(), 'cleanup-test');
const GIT_ENVIRONMENT = {
  ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com'
};

const slashes = value => value.replace(/\\/g, '/');

function git(folder, ...args) {
  const settings = ['-c', 'protocol.file.allow=always', '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];
  return execFileSync('git', ['-C', folder, ...settings, ...args], { env: GIT_ENVIRONMENT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function write(filePath, content = 'text\n') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function commitFile(folder, name, content = `${name}\n`) {
  write(path.join(folder, name), content);
  git(folder, 'add', '--', name);
  git(folder, 'commit', '--quiet', '-m', `Add ${path.basename(name)}`);
  return git(folder, 'rev-parse', 'HEAD');
}

function createServerRepo(root, name) {
  const folder = path.join(root, 'server', 'P', '_git', name);
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '--quiet', '--bare', '-b', 'main');
  return slashes(folder);
}

function fillServerRepo(root, remote, files) {
  const folder = path.join(root, 'first', path.basename(remote));
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '--quiet', '-b', 'main');
  git(folder, 'remote', 'add', 'origin', remote);
  Object.entries(files).forEach(([name, content]) => commitFile(folder, name, content));
  git(folder, 'push', '--quiet', 'origin', 'main');
  return folder;
}

const makeRoot = () => {
  fs.mkdirSync(TEST_FOLDER, { recursive: true });
  return slashes(fs.mkdtempSync(path.join(TEST_FOLDER, 'run-')));
};

function removeRoot(root) {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  try {
    fs.rmdirSync(TEST_FOLDER);
  } catch {
    // Another test still uses it
  }
}

const serverPaths = root => ({ api: `${root}/server/P/_git/api-repo`, lib: `${root}/server/P/_git/lib-repo` });

function cloneApi(root, folder, hasSubmodule) {
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  git(root, 'clone', '--quiet', ...(hasSubmodule ? ['--recurse-submodules'] : []), serverPaths(root).api, folder);
  return folder;
}

// Git is slow to start on Windows, so the first repos are made once for each test file and then copied
const templates = new Map();

function makeTemplate(hasSubmodule) {
  const root = makeRoot();
  process.on('exit', () => removeRoot(root));
  const servers = { api: createServerRepo(root, 'api-repo'), lib: createServerRepo(root, 'lib-repo') };
  fillServerRepo(root, servers.lib, { 'lib.txt': 'lib\n' });
  const ignored = ['node_modules/', '.env*', 'bin/', 'conf/', 'NOTES.md', ''].join('\n');
  const first = fillServerRepo(root, servers.api, { '.gitignore': ignored, 'a.txt': 'a\n' });
  if (hasSubmodule) {
    git(first, 'submodule', '--quiet', 'add', '../lib-repo', 'src/Lib');
    git(first, 'commit', '--quiet', '-m', 'Add submodule');
    git(first, 'push', '--quiet', 'origin', 'main');
  }
  cloneApi(root, `${root}/desk1/api`, hasSubmodule);
  return root;
}

function copyTemplate(root, hasSubmodule) {
  if (!templates.has(hasSubmodule)) templates.set(hasSubmodule, makeTemplate(hasSubmodule));
  const template = templates.get(hasSubmodule);
  fs.cpSync(template, root, { recursive: true, preserveTimestamps: true });
  // The address of the server is a full path
  for (const config of ['first/api-repo/.git/config', 'first/lib-repo/.git/config', 'desk1/api/.git/config', 'desk1/api/.git/modules/src/Lib/config']) {
    const file = `${root}/${config}`;
    if (fs.existsSync(file)) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll(template, root));
  }
}

// A server with the repo "api" and its submodule "lib", a desktop with a main clone, and an empty folder for copies
function createWorld(test, { hasSubmodule = false } = {}) {
  const root = makeRoot();
  test.after(() => removeRoot(root));
  copyTemplate(root, hasSubmodule);
  const servers = serverPaths(root);

  const config = {
    name: 'Project',
    devops: { url: `${root}/server`, finishedStates: ['Closed'] },
    stateGroups: { active: ['Active'] },
    repos: [
      { name: 'Api', id: 'aaaa', project: 'P', repository: 'api-repo', target: 'main' },
      { name: 'Lib', id: 'bbbb', project: 'P', repository: 'lib-repo', target: 'main' }
    ],
    copyFolders: [`${root}/wt`],
    desktops: [{ number: 1, folder: `${root}/desk1` }, { number: 2, folder: `${root}/desk2` }]
  };
  fs.mkdirSync(`${root}/wt`);
  write(`${root}/cockpit/project/workspace.json`, JSON.stringify(config));

  const world = {
    root, config, servers,
    wt: `${root}/wt`,
    main: `${root}/desk1/api`,
    logFile: `${root}/cockpit/project/cleanup-log.jsonl`,
    workItems: [], pullRequests: [], openItems: [], openSessions: [], sessions: [], programs: [],

    clone: folder => cloneApi(root, folder, hasSubmodule),
    addTask(id, state = 'Closed', pullRequestIds = []) {
      const relations = pullRequestIds.map(number => ({ rel: 'ArtifactLink', url: `vstfs:///Git/PullRequestId/p%2Faaaa%2F${number}` }));
      world.workItems.push({ id, fields: { 'System.State': state, 'System.AssignedTo': { id: ME } }, relations });
    },
    addPullRequest(id, branch, status, commit, repoId = 'aaaa') {
      world.pullRequests.push({
        pullRequestId: id, sourceRefName: `refs/heads/${branch}`, status, repository: { id: repoId, name: 'repo' }, lastMergeSourceCommit: { commitId: commit }
      });
    },
    // A worktree with a branch of its own, or on a single commit when the branch is null
    addCopy(name, branch, { clone = world.main, start = 'origin/main' } = {}) {
      const folder = `${world.wt}/${name}`;
      git(clone, 'worktree', 'add', '--quiet', ...(branch ? ['--no-track', '-b', branch] : ['--detach']), folder, start);
      if (hasSubmodule) git(folder, 'submodule', '--quiet', 'update', '--init');
      return folder;
    },
    readLog: () => fs.readFileSync(world.logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    branchesOf: clone => git(clone, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')
  };

  const folderOfRepo = { aaaa: servers.api, bbbb: servers.lib };
  const devops = {
    getMyUserId: async () => ME,
    getWorkItemsWithRelations: async ids => world.workItems.filter(item => ids.includes(item.id)),
    getActivePullRequests: async () => world.pullRequests.filter(pullRequest => pullRequest.status === 'active'),
    getPullRequest: async id => world.pullRequests.find(pullRequest => pullRequest.pullRequestId === id),
    getBranches: async id => git(folderOfRepo[id], 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n')
      .map(line => ({ name: line.split(' ')[0], objectId: line.split(' ')[1] }))
  };
  const cleanupOptions = { createDevops: () => devops, findSessions: async () => world.sessions, findPrograms: async () => world.programs };
  const createCleanupOfWorld = (more = {}) => createCleanup({
    cockpitDir: `${root}/cockpit`,
    getSources: async () => ({ openItems: world.openItems, sessionAnswer: { sessions: world.openSessions } }),
    ...cleanupOptions,
    ...more
  });
  const cleanup = createCleanupOfWorld();
  return Object.assign(world, {
    cleanupOptions,
    createCleanup: createCleanupOfWorld,
    list: async (key = '4001') => cleanup.list('project', key),
    items: async (key = '4001') => (await cleanup.list('project', key)).items,
    remove: async (ids, confirmLoss = []) => (await cleanup.removeItems('project', '4001', { ids, confirmLoss })).items,
    measure: async id => cleanup.measure('project', '4001', id)
  });
}

// ---------- for all tests ----------

const BRANCH = 'fix/#4001-x';
const exists = folder => fs.existsSync(folder);
const only = (items, kind) => {
  const found = items.filter(item => item.kind === kind);
  assert.equal(found.length, 1, `one ${kind} expected: ${JSON.stringify(items, null, 1)}`);
  return found[0];
};
const copyAt = (items, folder) => items.find(item => item.kind === 'copy' && item.path === folder);
const outcomes = results => results.map(item => [item.kind, item.result, item.reason]);

// A finished task with one copy, whose branch was merged by squash: the target has the change, but not the commits
function createFinishedTask(t, worldOptions) {
  const world = createWorld(t, worldOptions);
  const copy = world.addCopy('4001-api', BRANCH);
  const commit = commitFile(copy, 'work.txt');
  world.addPullRequest(71, BRANCH, 'completed', commit);
  world.addTask(4001, 'Closed', [71]);
  return { world, copy, commit };
}

module.exports = { BRANCH, createWorld, createFinishedTask, git, write, commitFile, exists, only, copyAt, outcomes };
