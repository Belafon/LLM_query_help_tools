import { useEffect, useRef } from 'react';

/**
 * Returns the ref for a button that opens the chat column. When the column is hidden again with its own button, the
 * keyboard continues at the button that opened it. "isOpenHere" tells that the column shows what this button opens.
 */
export default function useFocusAfterChat(isOpenHere, isColumnHidden) {
  const buttonRef = useRef(null);
  const wasOpenHere = useRef(isOpenHere);

  useEffect(() => {
    if (wasOpenHere.current && isColumnHidden && document.activeElement === document.body) buttonRef.current?.focus();
    wasOpenHere.current = isOpenHere;
  }, [isOpenHere, isColumnHidden]);
  return buttonRef;
}
