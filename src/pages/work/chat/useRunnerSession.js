import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { applyEvents, createChat } from './chatState';
import { readUnconfirmedPrompts, saveUnconfirmedPrompts } from './chatStorage';
import { fetchOlderMessages } from './runnerApi';
import { connectToSession } from './runnerConnection';

/** One Claude session with everything that the page shows of it and can do with it. */
export default function useRunnerSession({ sessionId, cwd }) {
  const [chat, dispatch] = useReducer(applyEvents, sessionId, id => createChat(readUnconfirmedPrompts(id)));
  const [connection, setConnection] = useState({ isConnected: false, problem: '' });
  const runner = useRef(null);

  useEffect(() => {
    const opened = connectToSession({ sessionId, cwd, onEvents: dispatch, onConnectionChange: setConnection });
    runner.current = opened;
    return () => opened.end();
  }, [sessionId, cwd]);

  useEffect(() => saveUnconfirmedPrompts(sessionId, chat.prompts), [sessionId, chat.prompts]);

  const actions = useMemo(() => ({
    /** Returns false when there is no connection, and then nothing was sent. */
    sendPrompt: ({ text, images }) => {
      const prompt = { clientId: crypto.randomUUID(), text, images, at: new Date().toISOString() };
      const isSent = runner.current.sendPrompt(prompt);
      if (isSent) dispatch([{ type: 'promptSent', prompt }]);
      return isSent;
    },
    forgetPrompt: clientId => dispatch([{ type: 'promptForgotten', clientId }]),
    /** "answer" is { decision } and, depending on the kind of the request, answers, mode or message. */
    answer: (requestId, answer) => {
      if (runner.current.send({ type: 'answer', requestId, ...answer })) dispatch([{ type: 'requestAnswered', requestId }]);
    },
    stop: () => {
      if (runner.current.send({ type: 'stop' })) dispatch([{ type: 'stopSent' }]);
    },
    setMode: mode => runner.current.send({ type: 'mode', mode }),
    setEffort: effort => runner.current.send({ type: 'effort', effort }),
    endProcess: () => runner.current.send({ type: 'close' }),
    reload: () => runner.current.reload(),
    hideProblem: () => dispatch([{ type: 'problemHidden' }]),
  }), []);

  const before = chat.messages[0]?.id;
  const loadOlder = useCallback(async () => {
    const page = await fetchOlderMessages({ sessionId, cwd, before });
    dispatch([{ type: 'olderMessagesLoaded', before, ...page }]);
  }, [sessionId, cwd, before]);

  return { chat, connection, actions, loadOlder };
}
