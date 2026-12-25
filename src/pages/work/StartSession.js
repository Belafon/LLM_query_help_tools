import React, { useEffect, useRef, useState } from 'react';
import { defaultEffortOf } from './chat/chatTexts';
import ModePicker, { EffortPicker } from './chat/ModePicker';
import { RadioChoice, SelectField, TextField } from './DialogFields';
import SkillsDialog from './SkillsDialog';
import { SENDS_TEXT } from './shortcuts/shortcutTexts';
import { addQuestion, findClientId, forgetClientId, useStartInfo, useStartPrompt } from './useSessionStart';
import { useWork } from './WorkActions';
import { startSession } from './workApi';
import { describeKey } from './workTexts';
import './StartSession.css';

// The first one is what the runner uses when the page names no model
export const MODELS = [
  { value: 'claude-opus-5-6', label: 'Opus 5.6' },
  { value: 'claude-opus-5-5', label: 'Opus 5.5' },
  { value: 'claude-fable-5-2', label: 'Fable 5.2' },
  { value: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { value: 'claude-haiku-5-5', label: 'Haiku 5.5' },
];

const StartHeader = ({ task, onHide }) => (
  <header className="chat-header">
    <div>
      <h2>Start a new Claude session for {describeKey(task.key)}</h2>
      <p className="work-small">Nothing runs until you press “Start Claude”.</p>
    </div>
    <div className="chat-header-actions">
      <button type="button" className="work-link" onClick={onHide}>Hide this form</button>
    </div>
  </header>
);

const StartNotReady = ({ problem, onTryAgain }) => (
  <div className="chat-loading">
    {problem ? (
      <>
        <p className="work-failure" role="alert">{problem}</p>
        <button type="button" className="work-button" onClick={onTryAgain}>Try again</button>
      </>
    ) : <p className="work-muted" role="status">Preparing the prompts for Claude…</p>}
  </div>
);

const SubtaskField = ({ subtasks, value, onChange }) => (
  <SelectField
    label="What this session works on"
    options={[
      { value: '', label: 'The whole task' },
      ...subtasks.map(({ id, title }, index) => ({ value: id, label: `Only subtask ${index + 1}: ${title}` })),
    ]}
    value={value}
    onChange={onChange}
  />
);

const PromptField = ({ isLoading, startPrompt: { prompt, isChanged, setPrompt, resetPrompt } }) => (
  <div>
    <TextField
      label="Prompt for Claude, you can change it"
      value={prompt}
      onChange={setPrompt}
      readOnly={isLoading}
      spellCheck={false}
    />
    {isChanged && (
      <p className="work-small">
        You changed this prompt.{' '}
        <button type="button" className="work-link" onClick={resetPrompt}>Use the prepared prompt again</button>
      </p>
    )}
  </div>
);

/** What the user wrote before the task moved to this desktop. It can be copied, but not started here as it is. */
const OtherPrompts = ({ desktop, startPrompt: { otherPrompts, forgetOtherPrompts } }) => otherPrompts.length > 0 && (
  <div>
    {otherPrompts.map(({ desktop: otherDesktop, text }) => (
      <TextField
        key={otherDesktop}
        label={`Your text for desktop ${otherDesktop}, to copy from`}
        value={text}
        readOnly
        spellCheck={false}
      />
    ))}
    <p className="work-small">
      The task is on desktop {desktop} now, and the prompt above was prepared for it.{' '}
      <button type="button" className="work-link" onClick={forgetOtherPrompts}>Remove this old text</button>
    </p>
  </div>
);

const SessionFolder = ({ info: { folder, desktop, skills } }) => {
  const { openDialog } = useWork();
  return (
    <div className="start-folder">
      <span title={folder}>Runs in {folder.split(/[\\/]/).filter(Boolean).pop()}, on desktop {desktop}</span>
      <button type="button" className="work-link" onClick={() => openDialog(SkillsDialog, { skills })}>
        Skills of this session ({skills.length})
      </button>
    </div>
  );
};

/**
 * The form that starts Claude for a task. "preset" is { choice, subtask, question }. "onTouch" is called as soon as the user
 * uses the form. "onStarted" gets the new session always, "onShowStarted" only when the user still looks at the form.
 */
const StartSession = ({ task, preset, onTouch, onStarted, onShowStarted, onHide }) => {
  const { workspace } = useWork();
  const [choiceId, setChoiceId] = useState(preset.choice);
  const [wantedSubtask, setWantedSubtask] = useState(preset.subtask);
  const [question] = useState(preset.question?.trim() || '');
  const [mode, setMode] = useState(null);
  const [model, setModel] = useState(MODELS[0].value);
  const [effort, setEffort] = useState(null);
  const [isStarting, setIsStarting] = useState(false);
  const [failure, setFailure] = useState('');
  const isShown = useRef(false);

  const taskName = `${workspace}.${task.key}`;
  const subtasks = task.split?.subtasks || [];
  const subtask = subtasks.some(({ id }) => id === wantedSubtask) ? wantedSubtask : '';
  const { info, isLoading, problem, tryAgain } = useStartInfo(
    workspace, task.key, subtask, subtasks.map(({ id }) => id).join(),
  );
  const choice = info?.choices.find(({ id }) => id === choiceId) || info?.choices.find(({ isPreselected }) => isPreselected);
  const startPrompt = useStartPrompt(
    // An older change of the prompt does not have this question, so it must not replace the prompt
    [taskName, subtask, choice?.id, ...(question ? [question] : [])].join('.'),
    info?.desktop,
    choice && addQuestion(choice.prompt, question),
  );
  const { prompt } = startPrompt;

  useEffect(() => {
    isShown.current = true;
    return () => { isShown.current = false; };
  }, []);

  if (!info || problem) {
    return (
      <section className="chat" aria-label="New Claude session">
        <StartHeader task={task} onHide={onHide} />
        <StartNotReady problem={problem} onTryAgain={tryAgain} />
      </section>
    );
  }

  const canStart = !isLoading && !isStarting && prompt.trim();
  const start = async () => {
    onTouch();
    setIsStarting(true);
    setFailure('');
    try {
      const { sessionId, title } = await startSession(workspace, task.key, {
        prompt,
        desktop: info.desktop,
        choice: choice.id,
        clientId: findClientId(taskName, prompt),
        // The backend knows the settings of the user better than this page
        ...(mode && { mode }),
        model,
        ...(effort && { effort }),
        ...(subtask && { subtask }),
      });
      forgetClientId(taskName);
      startPrompt.forgetAllPrompts();
      const session = { id: sessionId, cwd: info.folder, title: title || task.title, taskKey: task.key, subtask };
      onStarted(session);
      if (isShown.current) onShowStarted(session);
    } catch (error) {
      setFailure(error.message);
      setIsStarting(false);
      // The task is on another desktop now, which has its own prepared prompt
      if (error.isConflict) tryAgain();
    }
  };

  return (
    <section className="chat" aria-label="New Claude session" onChange={onTouch}>
      <StartHeader task={task} onHide={onHide} />
      <div className="start-fields" inert={isStarting}>
        {subtasks.length > 0 && <SubtaskField subtasks={subtasks} value={subtask} onChange={setWantedSubtask} />}
        <RadioChoice
          legend="What Claude should do"
          className="work-choice start-choices"
          options={info.choices.map(({ id, title, explanation }) => ({ value: id, label: title, note: explanation }))}
          value={choice.id}
          onChange={setChoiceId}
        />
        <PromptField isLoading={isLoading} startPrompt={startPrompt} />
        <OtherPrompts desktop={info.desktop} startPrompt={startPrompt} />
        <SessionFolder info={info} />
      </div>
      <div className="chat-end">
        <div role="alert">{failure && <p className="chat-note chat-note-bad">{failure}</p>}</div>
        <div className="start-end">
          <div className="start-settings" inert={isStarting}>
            <ModePicker mode={mode || info.mode} onChange={setMode} />
            <SelectField label="Model" options={MODELS} value={model} onChange={setModel} />
            <EffortPicker effort={effort || defaultEffortOf(info.efforts, model)} onChange={setEffort} />
          </div>
          <button
            type="button"
            className="work-button chat-main-button"
            aria-disabled={!canStart}
            onClick={() => canStart && start()}
            {...SENDS_TEXT}
          >
            {isStarting ? 'Starting Claude…' : 'Start Claude'}
          </button>
        </div>
      </div>
    </section>
  );
};

export default StartSession;
