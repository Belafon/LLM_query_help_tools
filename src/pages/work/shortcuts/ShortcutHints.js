import React from 'react';
import useShortcutKeys from './useShortcutKeys';
import './shortcuts.css';

/** Makes the shortcuts work on a work page. Shows the few that fit to what has the focus, unless the user hid them. */
const ShortcutHints = ({ frameRef, onShowAll, isHidden, onHide }) => {
  const hints = useShortcutKeys(frameRef, onShowAll);
  if (isHidden) return null;
  return (
    <div className="shortcut-hints" role="group" aria-label="Keyboard shortcuts for what has the focus">
      <ul>
        {hints.map(({ keys, text }) => <li key={`${keys} ${text}`}><kbd>{keys}</kbd> {text}</li>)}
      </ul>
      <button type="button" className="work-link" onClick={onHide}>Hide these hints</button>
    </div>
  );
};

export default ShortcutHints;
