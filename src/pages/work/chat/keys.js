/**
 * Enter sends and Shift+Enter makes a new line. While a character is being composed, Enter only finishes it.
 * Ctrl+Enter is a shortcut of the page, which sends before the field sees the key, so the field must not send again.
 */
export const isPlainEnter = event => (
  event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !event.nativeEvent.defaultPrevented
);
