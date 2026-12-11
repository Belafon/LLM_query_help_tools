import { useEffect, useState } from 'react';

const UPDATE_MS = 15 * 1000;

export default function useCurrentTime() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const update = () => setNow(Date.now());
    const interval = setInterval(update, UPDATE_MS);
    // Browsers slow down the timers of hidden pages.
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return now;
}
