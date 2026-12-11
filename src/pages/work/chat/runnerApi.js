import { BACKEND_URL } from '../../../config/backend';

// The runner accepts only the host name that the page itself was opened with. Tests use another port.
const RUNNER_ADDRESS = `${window.location.hostname || 'localhost'}:${process.env.REACT_APP_RUNNER_PORT || 3457}`;
const OLDER_MESSAGES_AT_ONCE = 100;
const START_TIMEOUT_MS = 20 * 1000;

export const RUNNER_SOCKET_URL = `ws://${RUNNER_ADDRESS}/live`;

async function readAnswer(response, whatFailed) {
  const answer = await response.json().catch(() => null);
  if (!response.ok || !answer) throw new Error(answer?.error || `${whatFailed} (error ${response.status}).`);
  return answer;
}

/** Throws an Error whose message can be shown to the user as it is. */
export async function startRunner() {
  let response;
  try {
    response = await fetch(`${BACKEND_URL}/api/work/runner/start`, {
      method: 'POST',
      signal: AbortSignal.timeout(START_TIMEOUT_MS),
    });
  } catch {
    throw new Error('The backend of this app cannot be reached. Start it in the project folder with "npm run backend".');
  }
  await readAnswer(response, 'The backend could not start the program that runs Claude');
}

/** Returns { messages, hasOlder }: the messages before the message with the id "before", oldest first. */
export async function fetchOlderMessages({ sessionId, cwd, before }) {
  const query = new URLSearchParams({ cwd: cwd || '', before, limit: OLDER_MESSAGES_AT_ONCE });
  const response = await fetch(`http://${RUNNER_ADDRESS}/sessions/${sessionId}/messages?${query}`, { cache: 'no-store' });
  return readAnswer(response, 'The older messages could not be loaded');
}
