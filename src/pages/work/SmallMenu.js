import React, { useEffect, useRef, useState } from 'react';

const STEPS = { ArrowDown: 1, ArrowUp: -1 };

/** A button that opens a list of rare actions. "actions" is a list of { label, run }. */
const SmallMenu = ({ label, actions }) => {
  const [isOpen, setIsOpen] = useState(false);
  const buttonRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    if (isOpen) listRef.current.querySelector('button').focus();
  }, [isOpen]);

  const close = () => {
    // The focus goes back first, so that a dialog can return it to this button later.
    buttonRef.current.focus();
    setIsOpen(false);
  };
  const handleKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
    if (!STEPS[event.key]) return;
    event.preventDefault();
    const entries = [...listRef.current.querySelectorAll('button')];
    const next = entries.indexOf(document.activeElement) + STEPS[event.key];
    entries[(next + entries.length) % entries.length].focus();
  };
  const closeWhenLeft = event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false);
  };

  return (
    <div className="work-menu" data-menu={isOpen || undefined} onBlur={closeWhenLeft}>
      <button
        ref={buttonRef}
        type="button"
        className="work-menu-button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        {label}
      </button>
      {isOpen && (
        <div ref={listRef} className="work-menu-list" role="menu" aria-label={label} tabIndex={-1} onKeyDown={handleKeyDown}>
          {actions.map(action => (
            <button
              key={action.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => { close(); action.run(); }}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default SmallMenu;
