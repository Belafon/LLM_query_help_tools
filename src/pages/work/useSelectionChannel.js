import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

const ANSWER_MS = 1000;
const RELOAD_MS = 3000;

const openChannel = (workspace, number) => new BroadcastChannel(`work-desktop/${workspace}/${number}`);
const isSame = (one, other) => JSON.stringify(one) === JSON.stringify(other);

/** Selects a task in the windows of another desktop. "session" is the value from the address or null. */
export function sendSelection(workspace, number, task, session) {
  const channel = openChannel(workspace, number);
  channel.postMessage({ type: 'selected', from: 'otherDesktop', selection: { task, session, preset: null } });
  channel.close();
}

/**
 * Keeps the selected task and session the same in both windows of a desktop. "side" is "main" or "side", or empty for
 * the page that shows everything: that one only follows a selection from another desktop.
 * Returns whether the other window is open. Until it had time to answer, the result is true.
 */
export default function useSelectionChannel(workspace, number, side) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { state: preset } = useLocation();
  const [isOtherOpen, setIsOtherOpen] = useState(true);
  const selection = { task: searchParams.get('task'), session: searchParams.get('session'), preset };
  // Both are needed, because the address changes a moment after "follow": the page can be drawn with the old one before
  const sharedSelection = useRef(selection);
  const addressSelection = useRef(selection);
  const sendRef = useRef(null);
  const followRef = useRef(null);

  const follow = wanted => {
    if (!wanted.task) return;
    sharedSelection.current = wanted;
    const { task, session } = wanted;
    setSearchParams({ task, ...(session && { session }) }, { replace: true, state: wanted.preset });
  };
  useEffect(() => { followRef.current = follow; });

  useEffect(() => {
    const channel = openChannel(workspace, number);
    let timer = null;
    const waitForOther = waitMs => {
      clearTimeout(timer);
      timer = setTimeout(() => setIsOtherOpen(false), waitMs);
    };
    const send = type => {
      if (!side) return;
      channel.postMessage({ type, from: side, selection: sharedSelection.current });
      if (type === 'asked' || type === 'selected') waitForOther(ANSWER_MS);
    };
    const sendClosed = () => send('closed');

    channel.onmessage = ({ data: { type, from, selection: received } }) => {
      if (from === 'otherDesktop') followRef.current(received);
      if (from === 'otherDesktop' || !side || from === side) return;
      // A reload closes the window, too, but then it asks again
      if (type === 'closed') {
        waitForOther(RELOAD_MS);
        return;
      }
      clearTimeout(timer);
      setIsOtherOpen(true);
      if (type === 'asked') send('selected');
      if (type === 'selected') {
        followRef.current(received);
        send('received');
      }
    };
    sendRef.current = send;
    setIsOtherOpen(true);
    send('asked');
    window.addEventListener('pagehide', sendClosed);
    return () => {
      window.removeEventListener('pagehide', sendClosed);
      sendClosed();
      clearTimeout(timer);
      channel.close();
    };
  }, [workspace, number, side]);

  useEffect(() => {
    const previous = addressSelection.current;
    if (isSame(previous, selection)) return;
    addressSelection.current = selection;
    if (isSame(sharedSelection.current, selection)) return;
    sharedSelection.current = selection;
    // An address without a task gets the first one, but nobody has selected that
    if (previous.task && selection.task) sendRef.current('selected');
  });

  return isOtherOpen;
}
