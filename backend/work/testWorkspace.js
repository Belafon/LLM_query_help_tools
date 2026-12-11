// Helpers for the tests: a temporary cockpit, what a load brings, and a small fake DevOps server. Nothing here talks to the real one.
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ME = 'me-id';
const TOKEN_VARIABLE = 'WORK_TEST_TOKEN';

const config = {
  name: 'Project',
  devops: { url: 'http://127.0.0.1:9/Org', apiVersion: '7.1', tokenEnvironmentVariable: TOKEN_VARIABLE, finishedStates: ['Closed', 'Resolved'] },
  stateGroups: { active: ['Active'], notStarted: ['New'], waiting: ['Waiting'], parked: ['Postponed'] },
  repos: [{ name: 'Api', id: 'aaaa', project: 'P', repository: 'api-repo', titleMark: 'API' }],
  copyFolders: [],
  desktops: [{ number: 1, folder: 'C:/work/Main' }, { number: 2, folder: 'C:/work/Main2' }]
};

function createCockpit(test, files = {}, devopsUrl = config.devops.url) {
  const cockpitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-'));
  test.after(() => fs.rmSync(cockpitDir, { recursive: true, force: true, maxRetries: 5 }));
  const folder = path.join(cockpitDir, 'project');
  const write = (name, content) => {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), typeof content === 'string' ? content : JSON.stringify(content));
  };
  const read = name => JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
  const readLines = name => fs.readFileSync(path.join(folder, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const ownConfig = { ...config, devops: { ...config.devops, url: devopsUrl } };
  Object.entries({ 'workspace.json': ownConfig, ...files }).forEach(([name, content]) => write(name, content));
  return { cockpitDir, folder, config: ownConfig, write, read, readLines, exists: name => fs.existsSync(path.join(folder, name)) };
}

const item = (id, state = 'New', { rev = 1, title = `Task ${id}`, text = 'About it' } = {}) => ({
  id, rev, fields: { 'System.Title': title, 'System.State': state, 'System.TeamProject': 'P', 'System.Description': text }, relations: []
});

const pullRequest = (id, branch, more = {}) => ({
  pullRequestId: id, title: `PR ${id}`, sourceRefName: `refs/heads/${branch}`, isDraft: false, mergeStatus: 'succeeded', creationDate: '2026-01-01T08:00:00.1234567Z',
  repository: { id: 'aaaa', name: 'api-repo', project: { name: 'P' } }, reviewers: [], threads: [], ...more
});

// What loadSources returns
const sources = (openItems, more = {}) => ({
  config, userId: ME, openItems, otherItems: [], pullRequests: [], gonePullRequests: [], builds: [], branches: [],
  disk: { entries: [], copies: [], unreadableFolders: [] }, copyStates: new Map(),
  sessionAnswer: { sessions: [], unreadable: 0, isOpenStateKnown: true }, fetchedAt: '2026-01-02T00:00:00.000Z', ...more
});

// Knows only reading the state of work items and changing them. `beforeChange(id)` can return an answer of its own.
async function startFakeDevops(test, states, { beforeChange = () => null } = {}) {
  process.env[TOKEN_VARIABLE] = 'test-token';
  const items = new Map(Object.entries(states).map(([id, state]) => [Number(id), { id: Number(id), rev: 1, state, history: null }]));
  const requests = [];
  const view = ({ id, rev, state }) => ({ id, rev, fields: { 'System.State': state, 'System.ChangedBy': { displayName: 'Test User' } } });

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const url = new URL(req.url, 'http://fake');
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    requests.push({ method: req.method, path: url.pathname, type: req.headers['content-type'], body: text && JSON.parse(text) });
    if (req.method === 'GET' && url.pathname.endsWith('/_apis/wit/workitems')) {
      return send(200, { value: url.searchParams.get('ids').split(',').map(id => items.get(Number(id))).filter(Boolean).map(view) });
    }
    const known = items.get(Number(url.pathname.split('/').pop()));
    if (req.method !== 'PATCH' || !known) return send(404, { message: 'Unknown request' });
    const ownAnswer = beforeChange(known, res);
    if (ownAnswer) return ownAnswer.status ? send(ownAnswer.status, ownAnswer.body) : undefined;
    const patch = JSON.parse(text);
    if (patch[0].op !== 'test' || patch[0].value !== known.rev) return send(412, { message: 'Test operation for path /rev failed' });
    for (const { path: field, value } of patch.slice(1)) known[field === '/fields/System.State' ? 'state' : 'history'] = value;
    known.rev += 1;
    return send(200, view(known));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  test.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}/Org`, items, requests, changes: () => requests.filter(({ method }) => method === 'PATCH') };
}

module.exports = { ME, config, createCockpit, item, pullRequest, sources, startFakeDevops };
