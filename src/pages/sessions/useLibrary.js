import { useCallback, useEffect, useRef, useState } from 'react';
import { listenToWorkMessages } from '../work/workMessages';
import { fetchLibrary } from './sessionsApi';

// The backend tells about changes of the library, but not when a session starts or stops working
const RELOAD_INTERVAL_MS = 60 * 1000;
const TIMEOUT_MS = 2 * 60 * 1000;
// The messages of the library belong to no workspace, and listenToWorkMessages passes those for "undefined"
const NO_WORKSPACE = undefined;

// A page that is opened again shows its old data at once, while it loads the new data
let lastAnswer = null;

const isPageVisible = () => document.visibilityState === 'visible';

const withoutType = ({ type, ...rest }) => rest;

/**
 * Loads GET /api/sessions/library and keeps it fresh: on "sessions-changed" from the backend, every minute while the
 * page is visible, and after a change of this page. Old data stays until new data arrives, so a reload never empties
 * the page. "sort" is the state of sorting; progress messages change it directly.
 */
export default function useLibrary() {
  const [data, setData] = useState(() => lastAnswer);
  const [sort, setSort] = useState(() => lastAnswer?.sort || null);
  const [failure, setFailure] = useState(null);
  const running = useRef(null);
  const isWanted = useRef(false);

  const load = useCallback(() => {
    // Several messages in a row cause one more load after the running one, not one for each
    if (running.current) {
      isWanted.current = true;
      return running.current.finished;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const request = { controller };
    running.current = request;
    request.finished = (async () => {
      try {
        const answer = await fetchLibrary({ signal: controller.signal });
        if (running.current !== request) return;
        lastAnswer = answer;
        setData(answer);
        setSort(answer.sort || null);
        setFailure(null);
      } catch (error) {
        if (running.current !== request) return;
        setFailure(controller.signal.aborted ? 'The backend did not answer within 2 minutes. This page tries again every minute.' : error.message);
      } finally {
        clearTimeout(timer);
        if (running.current === request) running.current = null;
      }
      if (isWanted.current) {
        isWanted.current = false;
        await load();
      }
    })();
    return request.finished;
  }, []);

  useEffect(() => {
    const loadIfVisible = () => {
      if (isPageVisible()) load();
    };
    load();
    const interval = setInterval(loadIfVisible, RELOAD_INTERVAL_MS);
    document.addEventListener('visibilitychange', loadIfVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', loadIfVisible);
      running.current?.controller.abort();
      running.current = null;
      isWanted.current = false;
    };
  }, [load]);

  useEffect(() => listenToWorkMessages(NO_WORKSPACE, message => {
    if (message.type === 'sessions-sort-progress') setSort(withoutType(message));
    // A hidden page loads when it becomes visible again
    else if ((message.type === 'sessions-changed' || message.type === 'reconnected') && isPageVisible()) load();
  }), [load]);

  return { data, sort, setSort, failure, reload: load };
}
