import { useEffect, useState } from 'react';
import { readStartPrompt, readStartTry, saveStartPrompt, saveStartTry } from './chat/chatStorage';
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

/** The prepared prompt, or what the user made of it. Each choice keeps its own changes, also after a reload. */
export function useStartPrompt(formName, prepared = '') {
  const [changes, setChanges] = useState({});
  const changed = formName in changes ? changes[formName] : readStartPrompt(formName);

  const change = text => {
    setChanges({ ...changes, [formName]: text });
    saveStartPrompt(formName, text);
  };
  return {
    prompt: changed ?? prepared,
    isChanged: changed !== null && changed !== prepared,
    setPrompt: change,
    resetPrompt: () => change(null),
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
