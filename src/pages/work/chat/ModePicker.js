import React, { useEffect, useId, useRef, useState } from 'react';
import { MODES, nameOfMode } from './chatTexts';

/** Shows how freely Claude may work, and changes it. */
const ModePicker = ({ mode, isDisabled, onChange }) => {
  const [isOpen, setIsOpen] = useState(false);
  const frameRef = useRef(null);
  const buttonRef = useRef(null);
  const listId = useId();

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeFromOutside = event => {
      if (!frameRef.current.contains(event.target)) setIsOpen(false);
    };
    document.addEventListener('pointerdown', closeFromOutside);
    return () => document.removeEventListener('pointerdown', closeFromOutside);
  }, [isOpen]);

  const close = () => {
    setIsOpen(false);
    buttonRef.current.focus();
  };

  return (
    <div
      className="chat-mode"
      data-menu={isOpen || undefined}
      ref={frameRef}
      onKeyDown={event => {
        if (event.key === 'Escape' && isOpen) close();
      }}
    >
      <button
        type="button"
        ref={buttonRef}
        className="work-menu-button"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listId : undefined}
        aria-disabled={isDisabled}
        onClick={() => !isDisabled && setIsOpen(!isOpen)}
      >
        Permissions: {nameOfMode(mode)}
      </button>
      {isOpen && (
        <div id={listId} className="chat-mode-list" role="group" aria-label="What Claude may do without asking">
          {MODES.map(({ id, name, explanation }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === mode}
              onClick={() => {
                if (id !== mode) onChange(id);
                close();
              }}
            >
              {name}
              <span className="work-small">{explanation}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default ModePicker;
