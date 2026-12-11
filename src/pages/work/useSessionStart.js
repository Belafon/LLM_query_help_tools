import { useEffect, useState } from 'react';
import { readStartPrompts, readStartTry, saveStartPrompts, saveStartTry } from './chat/chatStorage';
import { fetchSessionStart } from './workApi';

/**
 * Loads what a new session would get. It is loaded once and not with the page data, so that the prompt does not
 * change while the user reads it. While another subtask is loaded, "info" is still the one of the last subtask.
 */
export function useStartInfo(workspace, taskKey, subtask, subtaskIds) {
  const [info, setInfo] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [problem, setProblem] = useState('');
  const [tryCount, setTryCount] = useState(0);

  useEffect(() => {
    let isOutdated = false;
    setIsLoading(true);
    setProblem('');
    fetchSessionStart(workspace, taskKey, subtask)
      .then(answer => !isOutdated && setInfo(answer))
      .catch(error => !isOutdated && setProblem(error.message))
      .finally(() => !isOutdated && setIsLoading(false));
    return () => { isOutdated = true; };
  }, [workspace, taskKey, subtask, subtaskIds, tryCount]);

  return { info, isLoading, problem, tryAgain: () => setTryCount(count => count + 1) };
}

/** "question" is what the user typed in the chat of an older session. Empty without one. */
export const addQuestion = (prompt, question) => (question ? `${prompt}\n\nMy next question:\n${question}` : prompt);

/**
 * The prepared prompt, or what the user made of it. Each choice keeps its own changes, also after a reload.
 * A changed prompt is only for the desktop it was written for, because it can name the test database of that desktop.
 * After the task moved, "otherPrompts" are the texts for its earlier desktops: [{ desktop, text }].
 */
export function useStartPrompt(formName, desktop, prepared = '') {
  const [changes, setChanges] = useState({});
  const prompts = changes[formName] || readStartPrompts(formName);
  const changed = prompts[desktop] ?? null;

  const save = newPrompts => {
    setChanges({ ...changes, [formName]: newPrompts });
    saveStartPrompts(formName, newPrompts);
  };
  const { [desktop]: own, ...others } = prompts;
  return {
    prompt: changed ?? prepared,
    isChanged: changed !== null && changed !== prepared,
    otherPrompts: Object.entries(others).map(([number, text]) => ({ desktop: number, text })),
    setPrompt: text => save({ ...prompts, [desktop]: text }),
    resetPrompt: () => save(others),
    forgetOtherPrompts: () => save(own === undefined ? {} : { [desktop]: own }),
    forgetAllPrompts: () => save({}),
  };
}

// Outside of the form, because the user can leave it and come back while its start is still running.
const startTries = new Map();

/** A start that is repeated with the same prompt has the same id, and then it cannot start a second session. */
export function findClientId(taskName, prompt) {
  const lastTry = startTries.get(taskName) || readStartTry(taskName);
  const startTry = lastTry?.prompt === prompt ? lastTry : { clientId: crypto.randomUUID(), prompt };
  startTries.set(taskName, startTry);
  saveStartTry(taskName, startTry);
  return startTry.clientId;
}

export function forgetClientId(taskName) {
  startTries.delete(taskName);
  saveStartTry(taskName, null);
}
