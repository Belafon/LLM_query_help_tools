import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchWorkData } from './workApi';
import { listenToWorkMessages } from './workMessages';

const RELOAD_INTERVAL_MS = 60 * 1000;
const TIMEOUT_MS = 2 * 60 * 1000;

// Lets a page that is opened again show its old data at once, while it loads the new data.
const lastAnswers = new Map();

const isPageVisible = () => document.visibilityState === 'visible';

/**
 * Loads one part ("tasks" or "desktops") and keeps it fresh while the page is visible: the backend tells when
 * something changed, and the page also asks every minute.
 * Old data stays until new data arrives.
 */
export default function useWorkData(workspace, part) {
  const answerName = `${workspace}/${part}`;
  const [data, setData] = useState(() => lastAnswers.get(answerName) ?? null);
  const [failure, setFailure] = useState(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const runningRequest = useRef(null);

  const cancelRunningRequest = useCallback(() => {
    const request = runningRequest.current;
    runningRequest.current = null;
    if (request) {
      clearTimeout(request.timeout);
      request.controller.abort();
    }
  }, []);

  const runRequest = useCallback(async request => {
    const { controller, skipCache } = request;
    const isOutdated = () => runningRequest.current !== request;
    try {
      const answer = await fetchWorkData(workspace, part, { skipCache, signal: controller.signal });
      if (isOutdated()) return;
      lastAnswers.set(answerName, answer);
      setData(answer);
      setFailure(null);
    } catch (error) {
      if (isOutdated()) return;
      setFailure(controller.signal.aborted
        ? 'The backend did not answer within 2 minutes. Check that DevOps opens in your browser, then press Refresh.'
        : error.message);
    }

    clearTimeout(request.timeout);
    runningRequest.current = null;
    setIsRefreshing(false);
  }, [workspace, part, answerName]);

  const load = useCallback(({ skipCache = false } = {}) => {
    const running = runningRequest.current;
    if (running && (running.skipCache || !skipCache)) return running.finished;
    cancelRunningRequest();

    const controller = new AbortController();
    const request = { controller, skipCache, timeout: setTimeout(() => controller.abort(), TIMEOUT_MS) };
    runningRequest.current = request;
    setIsRefreshing(skipCache);
    request.finished = runRequest(request);
    return request.finished;
  }, [runRequest, cancelRunningRequest]);

  /** For use after a change: a request that is already running may still bring the old data. */
  const reload = useCallback(async () => {
    await runningRequest.current?.finished;
    await load();
  }, [load]);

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
      cancelRunningRequest();
    };
  }, [load, cancelRunningRequest]);

  useEffect(() => listenToWorkMessages(workspace, ({ type }) => {
    // A hidden page loads its data when it becomes visible again.
    if ((type === 'work-changed' || type === 'reconnected') && isPageVisible()) reload();
  }), [workspace, reload]);

  const refresh = useCallback(() => load({ skipCache: true }), [load]);
  return { data, failure, isRefreshing, refresh, reload };
}
