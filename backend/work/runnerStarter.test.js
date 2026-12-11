// Run: node --test backend/work/runnerStarter.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createRunnerStarter } = require('./runnerStarter');

async function startHealthServer(t, answer, port = 0) {
  const server = http.createServer((req, res) => res.end(JSON.stringify(answer)));
  t.after(() => server.close());
  await new Promise(resolve => { server.listen(port, '127.0.0.1', resolve); });
  return server.address().port;
}

async function findFreePort() {
  const server = http.createServer();
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise(resolve => { server.close(resolve); });
  return port;
}

const healthUrl = port => `http://127.0.0.1:${port}/health`;

test('does not start a second runner', async t => {
  let launches = 0;
  const ensureRunner = createRunnerStarter({ healthUrl: healthUrl(await startHealthServer(t, { ok: true })), launch: () => { launches += 1; } });
  assert.equal(await ensureRunner(), true);
  assert.equal(launches, 0);
});

test('starts the runner once for several calls and waits until it answers', async t => {
  const port = await findFreePort();
  let launches = 0;
  const launch = () => {
    launches += 1;
    setTimeout(() => startHealthServer(t, { ok: true }, port), 300);
  };
  const ensureRunner = createRunnerStarter({ healthUrl: healthUrl(port), launch });
  assert.deepEqual(await Promise.all([ensureRunner(), ensureRunner()]), [true, true]);
  assert.equal(launches, 1);
});

test('says when the runner does not start or another program uses its port', async t => {
  const options = { launch: () => {}, timeoutMs: 300 };
  assert.equal(await createRunnerStarter({ ...options, healthUrl: healthUrl(await findFreePort()) })(), false);
  assert.equal(await createRunnerStarter({ ...options, healthUrl: healthUrl(await startHealthServer(t, { hello: 1 })) })(), false);
});
