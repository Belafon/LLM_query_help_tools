import { useState } from 'react';
import { useWork } from './WorkActions';

/**
 * Sends one change and then loads the page data again, so that a dialog closes over the new data.
 * "save" returns true only after the backend confirmed the change. "progress" is a text while it runs, otherwise
 * null. "failure" stays until the next try.
 */
export default function useSave() {
  const { reload } = useWork();
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);

  const save = async send => {
    setProgress('Saving…');
    setFailure(null);
    try {
      await send();
    } catch (error) {
      // A part can be saved although the rest failed.
      const reloaded = reload();
      if (error.isConflict) await reloaded;
      setFailure(error);
      setProgress(null);
      return false;
    }
    setProgress('Saved, loading the page again…');
    await reload();
    setProgress(null);
    return true;
  };

  return { save, progress, failure };
}
