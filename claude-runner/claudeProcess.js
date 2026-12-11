// Starts Claude through the SDK and also tells the id of its process, which the SDK keeps for itself
const { spawn } = require('child_process');

// `query` is the function of the SDK. The answer is the same as without this, with `pid`.
const withProcessId = query => ({ prompt, options }) => {
  let child = null;
  const claude = query({
    prompt,
    options: {
      ...options,
      spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
        child = spawn(command, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
        return child;
      }
    }
  });
  return Object.defineProperty(claude, 'pid', { get: () => child && child.pid });
};

module.exports = { withProcessId };
