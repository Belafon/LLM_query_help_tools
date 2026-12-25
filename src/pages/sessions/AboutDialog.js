import React, { useState } from 'react';
import { TextField } from '../work/DialogFields';
import WorkDialog from '../work/WorkDialog';
import { useLibraryPage } from './pageState';
import { changeAbout } from './sessionsApi';

const MAX_ABOUT_LENGTH = 200;

// As the backend stores it
const cleanAbout = text => (text || '').replace(/\s+/g, ' ').trim();

/**
 * The one line under the title of a session. Once the user wrote it, Claude never changes it. An empty line gives
 * it back to Claude.
 */
const AboutDialog = ({ session, onClose }) => {
  const page = useLibraryPage();
  const [about, setAbout] = useState(session.about || '');
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);
  const title = `“${session.title || 'the session'}”`;

  const confirm = async () => {
    const text = cleanAbout(about);
    // Saving the same text would make it the user's line, so that Claude could no longer describe it
    if (text === cleanAbout(session.about)) {
      onClose();
      return;
    }
    setProgress('Saving…');
    setFailure(null);
    const { ok, error } = await page.runChange(
      () => changeAbout(session.id, text),
      text ? `Changed the about line of ${title}` : `Claude may write the about line of ${title} again`,
      { showsOwnError: true },
    );
    if (ok) onClose();
    else {
      setFailure(error);
      setProgress(null);
    }
  };

  return (
    <WorkDialog
      title={`What is “${session.title || 'this session'}” about?`}
      confirmLabel="Save"
      onConfirm={confirm}
      progress={progress}
      failure={failure}
      onClose={onClose}
    >
      <TextField
        isOneLine
        label="One plain sentence: what the session did or is doing"
        hint="Claude never changes a line that you wrote. Leave it empty to let Claude write it again."
        value={about}
        onChange={setAbout}
        maxLength={MAX_ABOUT_LENGTH}
        autoFocus
      />
    </WorkDialog>
  );
};

export default AboutDialog;
