import { useCallback, useEffect, useRef, useState } from 'react';
import { useWork } from './WorkActions';
import { deleteCleanupItem, fetchCleanup, fetchCleanupSize } from './workApi';

const MAX_WAIT_FOR_SIZE_MS = 60 * 1000;
// A branch can only be deleted after the copy that uses it.
const ORDER = ['copy', 'folder', 'branch'];

const NO_ITEMS = [];

/** What is left of the task: { isOffered, reason, items }. Without "list" and "problem" it is being loaded. */
export function useCleanupList(workspace, taskKey) {
  const [answer, setAnswer] = useState({});
  const [tryCount, setTryCount] = useState(0);

  useEffect(() => {
    let isOutdated = false;
    const show = newAnswer => !isOutdated && setAnswer(newAnswer);
    fetchCleanup(workspace, taskKey).then(list => show({ list }), error => show({ problem: error.message }));
    return () => { isOutdated = true; };
  }, [workspace, taskKey, tryCount]);

  const loadAgain = () => {
    setAnswer({});
    setTryCount(count => count + 1);
  };
  return { ...answer, loadAgain };
}

/**
 * Measures one folder after another, because measuring is slow. Returns { [id]: bytes }, null for an unknown size.
 * "stopMeasuring" ends when the running measurement ended: Windows refuses to delete a folder that is being read.
 */
export function useSizes(workspace, taskKey, items = NO_ITEMS, isPaused) {
  const [sizes, setSizes] = useState({});
  const knownSizes = useRef({});
  const job = useRef({});

  useEffect(() => {
    if (isPaused) return undefined;
    const current = { isStopped: false };
    const measureAll = async () => {
      for (const { id, kind } of items) {
        if (kind === 'branch' || id in knownSizes.current) continue;
        const size = await fetchCleanupSize(workspace, taskKey, id).catch(() => null);
        knownSizes.current = { ...knownSizes.current, [id]: size };
        setSizes(knownSizes.current);
        if (current.isStopped) return;
      }
    };
    current.finished = Promise.resolve().then(() => !current.isStopped && measureAll());
    job.current = current;
    return () => { current.isStopped = true; };
  }, [workspace, taskKey, items, isPaused]);

  const stopMeasuring = useCallback(() => {
    job.current.isStopped = true;
    return Promise.race([job.current.finished, new Promise(resolve => { setTimeout(resolve, MAX_WAIT_FOR_SIZE_MS); })]);
  }, []);
  return { sizes, stopMeasuring };
}

/**
 * Deletes one item after another, so that the user sees how far it is and can stop. "run" is
 * { items, results: { [id]: { result, reason } }, currentId, isFinished }, or null before the start.
 * "failure" means that the backend refused the first item, so nothing was deleted and the list is still right.
 */
export function useDeletion(workspace, taskKey) {
  const { reload } = useWork();
  const [run, setRun] = useState(null);
  const [failure, setFailure] = useState(null);
  const [isStopping, setIsStopping] = useState(false);
  const mustStop = useRef(false);

  useEffect(() => {
    mustStop.current = false;
    return () => { mustStop.current = true; };
  }, []);

  const start = async (selected, confirmedIds, prepare) => {
    const items = ORDER.flatMap(kind => selected.filter(item => item.kind === kind));
    const results = {};
    const show = more => setRun({ items, results: { ...results }, currentId: null, isFinished: false, ...more });
    mustStop.current = false;
    setIsStopping(false);
    setFailure(null);
    show();
    await prepare();

    for (const { id } of items) {
      if (mustStop.current) break;
      show({ currentId: id });
      try {
        results[id] = await deleteCleanupItem(workspace, taskKey, id, confirmedIds.includes(id));
      } catch (error) {
        if (error.isRefused && Object.keys(results).length === 0) {
          setRun(null);
          setFailure({ message: `${error.message} Nothing was deleted.` });
          return;
        }
        results[id] = { result: error.isRefused ? 'skipped' : 'unknown', reason: error.message };
        break;
      }
    }
    show({ isFinished: true });
    reload();
  };

  const stop = () => {
    mustStop.current = true;
    setIsStopping(true);
  };
  const forget = () => {
    setRun(null);
    setFailure(null);
  };
  return { run, failure, isStopping, start, stop, forget };
}
