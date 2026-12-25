import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { scrollBehavior } from '../shortcuts/smoothScroll';

const AT_END_PX = 40;
// A little of the prompt stays in view above the answer
const ABOVE_START_PX = 12;

const distanceToEnd = ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight;

/**
 * Keeps a growing conversation at its end while the user is there, and leaves it alone when the user scrolled up.
 * "newest" changes with every new text. "oldestId" changes when older messages were added at the top. "startId" is
 * the message that the opened conversation shows at its top: the start of Claude's newest answer. Without it, the
 * conversation opens at its end.
 */
export default function useStickToEnd({ newest, oldestId, startId }) {
  const logRef = useRef(null);
  const contentRef = useRef(null);
  const isAtEnd = useRef(true);
  const lastScrollTop = useRef(0);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const scrollToEnd = useCallback(() => {
    const log = logRef.current;
    isAtEnd.current = true;
    log.scrollTo({ top: log.scrollHeight, behavior: scrollBehavior() });
    setHasNewBelow(false);
  }, []);

  // Only when the conversation opens. The user reads an answer from its start, and its end is one key away.
  useLayoutEffect(() => {
    const log = logRef.current;
    const start = startId && log.querySelector(`[data-message-id="${CSS.escape(startId)}"]`);
    log.scrollTop = start
      ? log.scrollTop + start.getBoundingClientRect().top - log.getBoundingClientRect().top - ABOVE_START_PX
      : log.scrollHeight;
    isAtEnd.current = distanceToEnd(log) < AT_END_PX;
    lastScrollTop.current = log.scrollTop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onScroll = () => {
    const log = logRef.current;
    const distance = distanceToEnd(log);
    const hasMovedUp = log.scrollTop < lastScrollTop.current;
    // Already the first small step up must release the text, otherwise new text pulls the user down again
    if (hasMovedUp && distance > 1) isAtEnd.current = false;
    else if (distance < AT_END_PX) isAtEnd.current = true;
    if (isAtEnd.current) setHasNewBelow(false);
    lastScrollTop.current = log.scrollTop;
  };

  // Also runs when a form below the conversation opens or a long line wraps differently.
  // A layout effect ends before the browser measures the page without the closed conversation.
  // The scroll waits for the next frame: inside the observer it can show a scrollbar, which changes the sizes
  // again, and the browser reports that as an endless loop.
  useLayoutEffect(() => {
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (isAtEnd.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      });
    });
    observer.observe(logRef.current);
    observer.observe(contentRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  // Not for the text that was there when the conversation opened
  const shownNewest = useRef(newest);
  useEffect(() => {
    if (newest === shownNewest.current) return;
    shownNewest.current = newest;
    if (!isAtEnd.current) setHasNewBelow(true);
  }, [newest]);

  // Keeps the same text in view when older messages are added above it
  const oldest = useRef({ id: null, offsetTop: 0 });
  useLayoutEffect(() => {
    const log = logRef.current;
    const offsetOf = id => log.querySelector(`[data-message-id="${CSS.escape(id)}"]`)?.offsetTop;
    const { id, offsetTop } = oldest.current;
    const newOffsetTop = id && id !== oldestId ? offsetOf(id) : undefined;
    if (newOffsetTop > offsetTop && !isAtEnd.current) log.scrollTop = lastScrollTop.current + newOffsetTop - offsetTop;
    oldest.current = { id: oldestId, offsetTop: oldestId ? offsetOf(oldestId) : 0 };
  }, [oldestId]);

  return { logRef, contentRef, onScroll, hasNewBelow, scrollToEnd };
}
