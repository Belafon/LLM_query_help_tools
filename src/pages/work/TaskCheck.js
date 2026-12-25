import React, { useEffect, useState } from 'react';
import { defaultEffortOf } from './chat/chatTexts';
import ModePicker, { EffortPicker } from './chat/ModePicker';
import SessionChat from './chat/SessionChat';
import { SelectField, TextField } from './DialogFields';
import { MODELS } from './StartSession';
import { useWork } from './WorkActions';
import { fetchTaskCheck, startTaskCheck } from './workApi';
import WorkDialog from './WorkDialog';
import { countOf, describeAge } from './workTexts';

const storageName = workspace => `work-task-check-chat:${workspace}`;

function readStored(workspace) {
  try {
    return JSON.parse(localStorage.getItem(storageName(workspace)));
  } catch {
    return null;
  }
}

/** The check whose chat is open on My work, as { id, cwd, title }, or null. It stays open after a reload. */
export function useCheckChat(workspace) {
  const [session, setSession] = useState(() => readStored(workspace));
  const change = next => {
    setSession(next);
    try {
      if (next) localStorage.setItem(storageName(workspace), JSON.stringify(next));
      else localStorage.removeItem(storageName(workspace));
    } catch {}
  };
  return [session, change];
}

const folderName = folder => folder.split(/[\\/]/).filter(Boolean).pop();

const CheckFields = ({ info, prompt, onPromptChange, settings, onSettingsChange }) => {
  const { mode, model, effort } = settings;
  const change = values => onSettingsChange({ ...settings, ...values });
  return (
    <div className="work-check-fields">
      <TextField
        label="What Claude should do. You can change it"
        value={prompt}
        onChange={onPromptChange}
        spellCheck={false}
      />
      <p className="work-small">
        When you press Start, the app reads the facts of your {countOf(info.taskCount, 'active task')} and adds them below this
        text: DevOps, git after a fetch, and the end of their Claude sessions. That takes a few seconds.
      </p>
      <p className="work-small">
        Runs in {folderName(info.folder)}, on desktop {info.desktop}, which has the fewest active tasks. It changes no files there.
      </p>
      <div className="work-check-settings">
        <ModePicker mode={mode || info.mode} onChange={value => change({ mode: value })} />
        <SelectField label="Model" options={MODELS} value={model} onChange={value => change({ model: value })} />
        <EffortPicker effort={effort || defaultEffortOf(info.efforts, model)} onChange={value => change({ effort: value })} />
      </div>
    </div>
  );
};

/** Starts a session that checks all active tasks, or opens the last one. "onOpenChat" gets { id, cwd, title }. */
export const TaskCheckDialog = ({ onOpenChat, onClose }) => {
  const { workspace } = useWork();
  const [info, setInfo] = useState(null);
  const [problem, setProblem] = useState('');
  const [prompt, setPrompt] = useState('');
  const [settings, setSettings] = useState({ mode: null, model: MODELS[0].value, effort: null });
  const [progress, setProgress] = useState(null);
  const [failure, setFailure] = useState(null);
  // A second press after a lost answer gets the same session
  const [clientId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let isCancelled = false;
    fetchTaskCheck(workspace).then(
      answer => {
        if (isCancelled) return;
        setInfo(answer);
        setPrompt(answer.prompt);
      },
      error => !isCancelled && setProblem(error.message),
    );
    return () => { isCancelled = true; };
  }, [workspace]);

  const open = session => {
    onOpenChat(session);
    onClose();
  };
  const start = async () => {
    setProgress('Reading DevOps, git and the sessions, then starting Claude…');
    setFailure(null);
    try {
      const { mode, model, effort } = settings;
      const started = await startTaskCheck(workspace, {
        prompt, desktop: info.desktop, clientId, model, ...(mode && { mode }), ...(effort && { effort }),
      });
      open({ id: started.sessionId, cwd: started.cwd, title: started.title });
    } catch (error) {
      setFailure(error);
      setProgress(null);
    }
  };
  const last = info?.lastCheck;

  return (
    <WorkDialog
      title="Check all active tasks with Claude"
      confirmLabel="Start Claude"
      isConfirmDisabled={!info || !prompt.trim()}
      onConfirm={start}
      progress={progress}
      failure={failure}
      secondAction={last && { label: `Open the last check, started ${describeAge(last.startedAt, Date.now())}`, run: () => open(last) }}
      onClose={onClose}
    >
      <div className="work-check-dialog">
        <p>
          Claude checks each active task against DevOps, git and its sessions. It corrects every status that is wrong, writes
          one where it is missing, and tells you which tasks are done, so that you can close them. It changes no code and
          nothing in DevOps. The app reads the facts first and Claude mostly judges them, so for a faster and cheaper check,
          Sonnet with medium effort is also enough.
        </p>
        {!info && !problem && <p className="work-muted" role="status">Preparing the prompt…</p>}
        {problem && <p className="work-failure">{problem}</p>}
        {info && (
          <CheckFields info={info} prompt={prompt} onPromptChange={setPrompt} settings={settings} onSettingsChange={setSettings} />
        )}
      </div>
    </WorkDialog>
  );
};

/** The button on My work. */
export const TaskCheckButton = ({ onOpenChat }) => {
  const { openDialog } = useWork();
  return (
    <button
      type="button"
      className="work-button"
      title="Claude checks every active task, corrects its status and finds the tasks that are done"
      onClick={() => openDialog(TaskCheckDialog, { onOpenChat })}
    >
      Check all tasks
    </button>
  );
};

/** The chat of the check, in a column on the right of My work. */
export const TaskCheckChat = ({ session, onClose }) => {
  const { workspace } = useWork();
  return (
    <aside className="work-check-chat" aria-label="Chat of the check of all tasks">
      <SessionChat workspace={workspace} session={session} onClose={onClose} />
    </aside>
  );
};
