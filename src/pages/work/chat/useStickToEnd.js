import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const AT_END_PX = 40;

const distanceToEnd = ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight;

/**
 * Keeps a growing conversation at its end while the user is there, and leaves it alone when the user scrolled up.
 * "newest" changes with every new text. "oldestId" changes when older messages were added at the top.
 */
export default function useStickToEnd({ newest, oldestId }) {
  const logRef = useRef(null);
  const contentRef = useRef(null);
  const isAtEnd = useRef(true);
  const lastScrollTop = useRef(0);
  const [hasNewBelow, setHasNewBelow] = useState(false);

  const scrollToEnd = useCallback(() => {
    const log = logRef.current;
    isAtEnd.current = true;
    log.scrollTop = log.scrollHeight;
    setHasNewBelow(false);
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
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      if (isAtEnd.current) logRef.current.scrollTop = logRef.current.scrollHeight;
    });
    observer.observe(logRef.current);
    observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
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
