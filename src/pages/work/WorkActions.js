import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ShortcutHints from './shortcuts/ShortcutHints';
import ShortcutsDialog from './shortcuts/ShortcutsDialog';
import useDesktopWindows from './useDesktopWindows';
import useStoredFlags from './useStoredFlags';

const WorkContext = createContext(null);

/** What every part of a work page needs: { workspace, reload, activeCounts, openDialog, hasOpenDialog, showShortcuts, openWindows }. */
export const useWork = () => useContext(WorkContext);

/** An older backend does not send the version of a DevOps task, and then it cannot change anything either. */
export const canChangeTask = task => task.items.every(item => item.rev != null);

/** The button that opened a dialog is often gone after the change. The keyboard then continues here. */
function focusIfLost(element) {
  if (document.activeElement === document.body) element.focus({ preventScroll: true });
}

const Notice = ({ notice: { text, link }, onHide }) => {
  const noticeRef = useRef(null);
  useEffect(() => focusIfLost(noticeRef.current), []);
  return (
    <div className="work-notice" ref={noticeRef} tabIndex={-1} data-part="message">
      <span>{text}</span>
      {link && <Link to={link.to} onClick={onHide}>{link.text}</Link>}
      <button type="button" className="work-link" onClick={onHide}>Hide this message</button>
    </div>
  );
};

/**
 * The frame of both work pages. Holds the one open dialog of the page: it stands outside of the task rows,
 * because a row can disappear while its dialog still has to show an error.
 */
export const WorkActions = ({ workspace, reload, activeCounts, className = '', children }) => {
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState(null);
  const [{ areHintsHidden }, toggleShortcutFlag] = useStoredFlags('work-shortcuts');
  const { openWindows, handleLinkClick } = useDesktopWindows(workspace, setNotice);
  const frameRef = useRef(null);
  const hadDialog = useRef(false);
  // A ref, because code that waited for the backend must see the dialog of now, not of its start.
  const isDialogOpen = useRef(false);

  useEffect(() => {
    if (!dialog && hadDialog.current) focusIfLost(frameRef.current);
  }, [dialog]);

  const openDialog = (Dialog, props) => {
    hadDialog.current = true;
    isDialogOpen.current = true;
    setNotice(null);
    setDialog({ Dialog, props });
  };
  /** "doneNotice" is { text, link } after a change that the backend confirmed. */
  const closeDialog = doneNotice => {
    isDialogOpen.current = false;
    setDialog(null);
    if (doneNotice) setNotice(doneNotice);
  };

  const hasOpenDialog = () => isDialogOpen.current;
  const toggleHints = () => toggleShortcutFlag('areHintsHidden');
  const showShortcuts = () => {
    if (!hasOpenDialog()) openDialog(ShortcutsDialog, { areHintsHidden, onToggleHints: toggleHints });
  };

  return (
    <WorkContext.Provider value={{ workspace, reload, activeCounts, openDialog, hasOpenDialog, showShortcuts, openWindows }}>
      <div className={`work-page ${className}`} ref={frameRef} tabIndex={-1} onClickCapture={handleLinkClick}>
        {children}
        <div className="work-page-end">
          <div role="status">
            {notice && <Notice notice={notice} onHide={() => setNotice(null)} />}
          </div>
          <ShortcutHints frameRef={frameRef} onShowAll={showShortcuts} isHidden={areHintsHidden} onHide={toggleHints} />
        </div>
        {dialog && <dialog.Dialog {...dialog.props} onClose={closeDialog} />}
      </div>
    </WorkContext.Provider>
  );
};
