import React, { useId } from 'react';

/** The browser shows this message next to the field and does not send the form. */
const refuseWith = message => field => field?.setCustomValidity(message || '');

function findTextProblem(value, missingMessage, maxLength) {
  if (missingMessage && !value.trim()) return missingMessage;
  if (value.length > maxLength) return `This has ${value.length} characters. Shorten it to ${maxLength}.`;
  return '';
}

export const TextField = ({ label, hint, value, onChange, missingMessage, maxLength, isOneLine, ...others }) => {
  const id = useId();
  const Field = isOneLine ? 'input' : 'textarea';
  return (
    <div className="work-field">
      <label htmlFor={id}>{label}</label>
      {hint && <span id={`${id}-hint`} className="work-small">{hint}</span>}
      <Field
        {...others}
        id={id}
        ref={refuseWith(findTextProblem(value, missingMessage, maxLength))}
        aria-describedby={hint ? `${id}-hint` : undefined}
        rows={isOneLine ? undefined : 2}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </div>
  );
};

/** "options" is a list of { value, label, note }. */
export const RadioChoice = ({ legend, options, value, onChange, missingMessage, className = 'work-choice' }) => {
  const name = useId();
  const isMissing = !options.some(option => option.value === value);
  return (
    <fieldset className={className}>
      <legend>{legend}</legend>
      {options.map(option => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            ref={refuseWith(isMissing && missingMessage)}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          <span>{option.label}{option.note && <span className="work-small"> {option.note}</span>}</span>
        </label>
      ))}
    </fieldset>
  );
};

export const SelectField = ({ label, options, value, onChange }) => {
  const id = useId();
  return (
    <div className="work-assign">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={event => onChange(event.target.value)}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
};
