import { useEffect, useRef, useState } from 'react';
import createNavigation from './navigation';
import pressFocused from './pressFocused';
import readShortcut from './readShortcut';
import { describeHints } from './shortcutTexts';
import { deleteBefore, isTextField, moveTextCursor } from './textField';

// Claude writes many small pieces of text, and the page changes with each of them
const COLLECT_CHANGES_MS = 150;

/** Listens to the shortcuts of one work page and returns the hints for what has the focus, see "describeHints". */
export default function useShortcutKeys(frameRef, onShowAll) {
  const [hints, setHints] = useState([]);
  const showAllRef = useRef(onShowAll);
  useEffect(() => { showAllRef.current = onShowAll; });

  useEffect(() => {
    const frame = frameRef.current;
    const navigation = createNavigation(frame);
    let timer = null;

    const updateHints = () => {
      const next = describeHints(navigation.describeFocus());
      setHints(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    const updateSoon = () => {
      timer = timer || setTimeout(() => {
        timer = null;
        navigation.restoreFocus();
        updateHints();
      }, COLLECT_CHANGES_MS);
    };

    const actions = {
      goToPart: navigation.goToPart,
      moveFocus: navigation.moveFocus,
      moveTextCursor: direction => moveTextCursor(document.activeElement, direction, false),
      selectText: direction => moveTextCursor(document.activeElement, direction, true),
      deleteBefore,
    };
    // A key that is held down must not do these twice
    const actionsOnce = {
      press: () => {
        const active = navigation.findActive();
        if (active) pressFocused(active);
      },
      showAll: () => showAllRef.current(),
    };

    const handleKeyDown = event => {
      const isInTextField = isTextField(document.activeElement);
      // For example the launcher, which lies above every page of this app
      if (isInTextField && !navigation.findActive()) return;
      const shortcut = readShortcut(event, isInTextField);
      if (!shortcut) return;
      event.preventDefault();
      const { action, direction } = shortcut;
      if (actions[action]) actions[action](direction);
      else if (!event.repeat) actionsOnce[action]();
    };
    const handleFocus = ({ target }) => {
      navigation.remember(target);
      updateHints();
    };

    const observer = new MutationObserver(updateSoon);
    observer.observe(frame, { childList: true, subtree: true });
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('pointerdown', navigation.forgetFocused, true);
    window.addEventListener('resize', updateSoon);
    frame.addEventListener('focusin', handleFocus);
    frame.addEventListener('focusout', updateSoon);
    updateHints();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('pointerdown', navigation.forgetFocused, true);
      window.removeEventListener('resize', updateSoon);
      frame.removeEventListener('focusin', handleFocus);
      frame.removeEventListener('focusout', updateSoon);
    };
  }, [frameRef]);

  return hints;
}
