import React, { useEffect, useRef } from 'react';
import WorkDialog from '../WorkDialog';
import { SHORTCUT_GROUPS } from './shortcutTexts';

/** "extraGroups" are shortcuts of one page, in the form of SHORTCUT_GROUPS. They come first. */
const ShortcutsDialog = ({ areHintsHidden, onToggleHints, extraGroups = [], onClose }) => {
  const listRef = useRef(null);
  // Not on a button: the user wants to read first
  useEffect(() => listRef.current.focus({ preventScroll: true }), []);

  const toggleHints = {
    label: areHintsHidden ? 'Show hints at the bottom of the page' : 'Hide the hints at the bottom of the page',
    run: () => {
      onToggleHints();
      onClose();
    },
  };
  return (
    <WorkDialog title="Keyboard shortcuts" secondAction={toggleHints} onClose={onClose}>
      <div className="shortcut-list" ref={listRef} tabIndex={-1}>
        {[...extraGroups, ...SHORTCUT_GROUPS].map(({ title, shortcuts }) => (
          <section key={title}>
            <h3>{title}</h3>
            <dl>
              {shortcuts.map(({ keys, text }) => (
                <div key={keys}>
                  <dt><kbd>{keys}</kbd></dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </WorkDialog>
  );
};

export default ShortcutsDialog;
