import { useCallback, useState } from 'react';
import { readDraft, saveDraft } from './chatStorage';

/** The prompt that the user is writing. The text survives a reload of the page, pictures do not. */
export default function useDraft(sessionId) {
  const [text, setShownText] = useState(() => readDraft(sessionId));
  const [pictures, setPictures] = useState([]);

  const setText = useCallback(newText => {
    setShownText(newText);
    saveDraft(sessionId, newText);
  }, [sessionId]);

  const clear = useCallback(() => {
    setText('');
    setPictures([]);
  }, [setText]);

  /** A prompt that was not sent comes back, in front of what the user wrote in the meantime. */
  const putBack = useCallback(prompt => {
    setText([prompt.text, text].filter(part => part.trim()).join('\n\n'));
    setPictures(current => [...prompt.images, ...current]);
  }, [setText, text]);

  return { text, setText, pictures, setPictures, clear, putBack };
}
