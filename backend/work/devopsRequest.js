// Sends one request to Azure DevOps and explains what went wrong.
// Only devopsClient.js (reads) and devopsWriter.js (the two allowed changes) may use it. A test checks that.
const DEFAULT_TIMEOUT_MS = 15000;

function describeNetworkError(error) {
  if (error.name === 'TimeoutError') return 'DevOps did not answer in time.';
  const code = error.cause && error.cause.code;
  return `DevOps cannot be reached${code ? ` (${code})` : ''}. Check the network or VPN.`;
}

function describeHttpError(status, body, tokenVariable) {
  if (status === 401 || status === 403 || (status >= 300 && status < 400)) {
    return `DevOps refused the token in ${tokenVariable} (HTTP ${status}). It may have expired or may miss a permission.`;
  }
  const detail = body && typeof body.message === 'string' ? `: ${body.message}` : '.';
  return `DevOps answered with an error (HTTP ${status})${detail}`;
}

// The error has `status` only when DevOps answered
async function sendDevopsRequest({ url, tokenEnvironmentVariable, timeoutMs = DEFAULT_TIMEOUT_MS }, apiPath, options = {}) {
  const token = process.env[tokenEnvironmentVariable];
  if (!token) throw new Error(`The DevOps token is missing. Set the environment variable ${tokenEnvironmentVariable} and restart the app.`);

  let response;
  let text;
  try {
    response = await fetch(`${url}/_apis/${apiPath}`, {
      ...options,
      // DevOps redirects to a login page when it does not accept the token
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        ...options.headers,
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`:${token}`).toString('base64')}`
      }
    });
    text = await response.text();
  } catch (error) {
    throw new Error(describeNetworkError(error));
  }

  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    if (response.ok) throw new Error('DevOps answered with something that is not JSON, probably a login page.');
  }
  if (!response.ok) throw Object.assign(new Error(describeHttpError(response.status, body, tokenEnvironmentVariable)), { status: response.status });
  return body;
}

module.exports = { sendDevopsRequest };
