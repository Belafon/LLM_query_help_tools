// The real SDK starts a small program of this test instead of Claude. Nothing is sent to a model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadClaudeQuery } = require('./packages');

test('the process id is the one of the program that the SDK started', async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  t.after(() => fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const program = path.join(folder, 'claude.js');
  fs.writeFileSync(program, 'console.log(JSON.stringify({ type: "system", subtype: "test", pid: process.pid })); process.stdin.resume();');
  const query = await loadClaudeQuery();
  const claude = query({
    prompt: (async function* prompts() { await new Promise(() => {}); yield null; })(),
    options: { pathToClaudeCodeExecutable: program, cwd: os.tmpdir(), env: { ...process.env, CLAUDE_CONFIG_DIR: folder } }
  });
  t.after(() => claude.close());
  const { value } = await claude.next();
  assert.deepEqual([value.subtype, value.pid], ['test', claude.pid]);
});
