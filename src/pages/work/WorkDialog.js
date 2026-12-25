import React, { useId, useLayoutEffect, useRef } from 'react';
import { SENDS_TEXT } from './shortcuts/shortcutTexts';
import './WorkDialog.css';

/**
 * A question with one main button. The browser keeps the keyboard inside the dialog, closes it with Escape and
 * moves the focus back afterwards. Without "confirmLabel" the dialog can only be closed.
 * The focus starts at the field with "data-first-focus", else at the selected choice.
 * "progress" and "failure" come from useSave. "isConfirmDisabled" is for a dialog where nothing is chosen yet.
 */
const WorkDialog = ({ title, confirmLabel, isConfirmDisabled, onConfirm, progress, failure, secondAction, onClose, children }) => {
  const dialogRef = useRef(null);
  const isSaving = Boolean(progress);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    // The browser would start at the first choice, also when another one is selected.
    (dialog.querySelector('[data-first-focus]') || dialog.querySelector('input:checked'))?.focus();
    return () => dialog.close();
  }, []);

  const handleClose = () => {
    if (dialogRef.current?.open) return;
    // A second Escape closes the dialog always, but a running change must still be able to show its error.
    if (isSaving) dialogRef.current?.showModal();
    else onClose();
  };
  const handleSubmit = event => {
    event.preventDefault();
    if (!isSaving && !isConfirmDisabled) onConfirm();
  };

  return (
    <dialog
      ref={dialogRef}
      className="work-dialog"
      aria-labelledby={titleId}
      onCancel={event => isSaving && event.preventDefault()}
      onClose={handleClose}
    >
      <form onSubmit={handleSubmit}>
        <h2 id={titleId}>{title}</h2>
        {children}
        <div role="alert">
          {failure && <p className="work-failure">{failure.message}</p>}
        </div>
        <div className="work-dialog-end">
          {secondAction && (
            <button
              type="button"
              className="work-link work-dialog-second"
              aria-disabled={isSaving}
              onClick={() => !isSaving && secondAction.run()}
            >
              {secondAction.label}
            </button>
          )}
          <button type="button" className="work-button" aria-disabled={isSaving} onClick={() => !isSaving && onClose()}>
            {confirmLabel ? 'Cancel' : 'Close'}
          </button>
          {confirmLabel && (
            <button type="submit" className="work-button work-button-main" aria-disabled={isSaving || Boolean(isConfirmDisabled)} {...SENDS_TEXT}>
              {progress || confirmLabel}
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
};

export default WorkDialog;
