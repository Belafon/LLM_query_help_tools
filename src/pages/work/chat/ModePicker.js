import React, { useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_EFFORT, EFFORTS, MODES } from './chatTexts';

/**
 * A button that shows one setting of the session and opens a list to change it.
 * "options" are { id, name, explanation }. "note" is shown under the list. "unsetText" is shown while "value" is
 * empty, for a setting that comes from the user's settings of Claude when it is not chosen here.
 */
const SettingPicker = ({ label, listLabel, options, value, note, unsetText, isDisabled, onChange }) => {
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
        {label}: {options.find(({ id }) => id === value)?.name || value || unsetText}
      </button>
      {isOpen && (
        <div id={listId} className="chat-mode-list" role="group" aria-label={listLabel}>
          {options.map(({ id, name, explanation }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === value}
              onClick={() => {
                if (id !== value) onChange(id);
                close();
              }}
            >
              {name}
              <span className="work-small">{explanation}</span>
            </button>
          ))}
          {note && <p className="work-small chat-mode-note">{note}</p>}
        </div>
      )}
    </div>
  );
};

/** Shows how freely Claude may work, and changes it. */
const ModePicker = ({ mode, unsetText, isDisabled, onChange }) => (
  <SettingPicker
    label="Permissions"
    listLabel="What Claude may do without asking"
    options={MODES}
    value={mode}
    unsetText={unsetText}
    isDisabled={isDisabled}
    onChange={onChange}
  />
);

/** Shows how much Claude thinks before it answers, and changes it. "note" says when a change takes effect. */
export const EffortPicker = ({ effort, note, unsetText, isDisabled, onChange }) => (
  <SettingPicker
    label="Effort"
    listLabel="How much Claude thinks before it answers"
    options={EFFORTS}
    value={effort || (unsetText ? null : DEFAULT_EFFORT)}
    note={note}
    unsetText={unsetText}
    isDisabled={isDisabled}
    onChange={onChange}
  />
);

export default ModePicker;
