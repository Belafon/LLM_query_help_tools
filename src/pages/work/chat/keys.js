/** Enter sends and Shift+Enter makes a new line. While a character is being composed, Enter only finishes it. */
export const isPlainEnter = event => event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing;
