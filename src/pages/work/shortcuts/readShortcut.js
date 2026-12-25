const DIRECTIONS = { KeyH: 'left', KeyJ: 'down', KeyK: 'up', KeyL: 'right' };

/**
 * Says what a key means: { action, direction }, or null when the page has no shortcut for it. Uses the place of the
 * key and not its letter, so that every keyboard layout works.
 */
export default function readShortcut(event, isInTextField) {
  const { code, key, ctrlKey, altKey, shiftKey, metaKey } = event;
  const direction = DIRECTIONS[code];
  // 229 is what some browsers send while an input method composes a character
  if (event.isComposing || event.keyCode === 229) return null;
  // Ctrl+Alt belongs to the shortcuts of the whole PC, and it is also how the browser reports AltGr
  if (metaKey || (ctrlKey && altKey)) return null;

  if (altKey) return direction && !shiftKey ? { action: 'goToPart', direction } : null;
  if (ctrlKey && isInTextField && direction) return { action: shiftKey ? 'selectText' : 'moveTextCursor', direction };
  if (ctrlKey && shiftKey) return null;
  if (ctrlKey && code === 'Quote') return { action: 'press' };
  // The usual key for sending what one wrote, also in a text field where Enter makes a new line
  if (ctrlKey && isInTextField && key === 'Enter') return { action: 'press' };
  if (ctrlKey && isInTextField && code === 'Semicolon') return { action: 'deleteBefore' };
  if (isInTextField) return null;
  if (!ctrlKey && (key === '?' || (shiftKey && code === 'Slash'))) return { action: 'showAll' };
  return direction && !shiftKey ? { action: 'moveFocus', direction } : null;
}
