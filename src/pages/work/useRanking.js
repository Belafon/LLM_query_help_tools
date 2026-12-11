import { useCallback, useEffect, useRef, useState } from 'react';
import { useWork } from './WorkActions';
import { fetchRanking, startRanking } from './workApi';
import { listenToWorkMessages } from './workMessages';

const POLL_MS = 5000;

/** Follows the ranking that runs in the backend, also when it was started in another window. */
export default function useRanking() {
  const { workspace, reload } = useWork();
  // As sent by the backend: { isRunning, done, total, finishedAt, problem }
  const [ranking, setRanking] = useState(null);
  const [isStarting, setIsStarting] = useState(false);
  const [startFailure, setStartFailure] = useState(null);
  const wasRunning = useRef(false);
  const isRunning = Boolean(ranking?.isRunning);

  const loadRanking = useCallback(
    // Without an answer the last known progress stays. The page itself already tells when the backend is gone.
    () => fetchRanking(workspace).then(setRanking, () => {}),
    [workspace],
  );

  useEffect(() => {
    loadRanking();
    return listenToWorkMessages(workspace, message => {
      if (message.type === 'work-rank-progress') setRanking(known => ({ ...known, finishedAt: null, ...message }));
    });
  }, [workspace, loadRanking]);

  useEffect(() => {
    if (!isRunning) return undefined;
    const interval = setInterval(loadRanking, POLL_MS);
    return () => clearInterval(interval);
  }, [isRunning, loadRanking]);

  useEffect(() => {
    if (wasRunning.current && !isRunning) reload();
    wasRunning.current = isRunning;
  }, [isRunning, reload]);

  const start = async () => {
    setIsStarting(true);
    setStartFailure(null);
    try {
      await startRanking(workspace);
      await loadRanking();
      // A short ranking can be finished already.
      await reload();
    } catch (error) {
      setStartFailure(error);
    }
    setIsStarting(false);
  };

  return { ranking, isRunning, isStarting, startFailure, start };
}
