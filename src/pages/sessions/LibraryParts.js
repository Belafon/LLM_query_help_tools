import React, { useEffect, useId, useRef, useState } from 'react';
import { findNameProblem } from './libraryModel';
import { splitByWords } from './librarySearch';
import { folderStateOf } from './sessionsTexts';

/** A text with the words of the search marked. */
export const Highlighted = ({ text, words }) => (
  words?.length
    ? splitByWords(text, words).map((part, index) => (part.isHit ? <mark key={index}>{part.text}</mark> : part.text))
    : text
);

/** Blue: a session inside is working. Orange: a session inside waits for the user. */
export const StateDot = ({ node }) => {
  const state = folderStateOf(node);
  if (!state) return <span className="lib-dot" aria-hidden="true" />;
  return <span className={`lib-dot lib-dot-${state.kind}`} role="img" aria-label={state.text} title={state.text} />;
};

/**
 * A name field in place of a folder name: for a new folder and for a rename. Enter or leaving the field saves,
 * Escape cancels. "onSave(name)" returns '' when it is saved, otherwise the reason why not.
 * "siblings" are the nodes next to the folder, to say at once when the name is taken.
 */
export const InlineName = ({ label, initial = '', siblings, ownId, onSave, onCancel, className = '' }) => {
  const [name, setName] = useState(initial);
  const [problem, setProblem] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef(null);
  const problemId = useId();

  useEffect(() => {
    inputRef.current.focus({ focusVisible: true });
    inputRef.current.select();
  }, []);

  const isUnchanged = () => !name.trim() || name.trim() === initial.trim();
  const save = async () => {
    if (isSaving) return;
    if (isUnchanged()) {
      onCancel();
      return;
    }
    const found = findNameProblem(name, siblings, ownId);
    if (found) {
      setProblem(found);
      return;
    }
    setIsSaving(true);
    const refusal = await onSave(name.trim());
    if (refusal) {
      setProblem(refusal);
      setIsSaving(false);
    }
  };

  return (
    <form
      className={`lib-inline-name ${className}`}
      onSubmit={event => {
        event.preventDefault();
        save();
      }}
    >
      <input
        ref={inputRef}
        value={name}
        aria-label={label}
        aria-invalid={Boolean(problem)}
        aria-describedby={problem ? problemId : undefined}
        readOnly={isSaving}
        spellCheck={false}
        onChange={event => {
          setName(event.target.value);
          setProblem('');
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }}
        onBlur={() => {
          if (isUnchanged()) onCancel();
          else save();
        }}
      />
      {problem && <span id={problemId} className="lib-inline-problem" role="alert">{problem}</span>}
    </form>
  );
};
