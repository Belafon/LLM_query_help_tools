import { useEffect, useRef, useState } from 'react';
import { countOf } from '../work/workTexts';

/*
 * Drag and drop with the events of the browser. What is dragged is { kind: 'sessions', ids } or { kind: 'folder', id }.
 * The browser does not show the data of a drag before the drop, so the drag of this page is also kept here.
 */
const DRAG_TYPE = 'application/x-session-library';
const UNFOLD_AFTER_MS = 700;

let current = null;
const listeners = new Set();

const tell = () => listeners.forEach(listener => listener(current));

/** Shows "3 sessions" next to the pointer instead of a picture of one row. */
function setCountPicture(event, text) {
  const picture = document.createElement('div');
  picture.className = 'lib-drag-picture';
  picture.textContent = text;
  document.body.append(picture);
  event.dataTransfer.setDragImage?.(picture, -12, -8);
  setTimeout(() => picture.remove());
}

export function startDrag(event, drag, text) {
  event.stopPropagation();
  current = drag;
  event.dataTransfer.effectAllowed = 'copyMove';
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag));
  event.dataTransfer.setData('text/plain', text);
  if (drag.kind === 'sessions' && drag.ids.length > 1) setCountPicture(event, countOf(drag.ids.length, 'session'));
  // A change of the page in the same moment can cancel the drag in Chrome
  setTimeout(tell);
}

export function endDrag() {
  current = null;
  setTimeout(tell);
}

export const currentDrag = () => current;

/** The drag that is going on now, or null. For drop places that are shown only while something is dragged. */
export function useCurrentDrag() {
  const [drag, setDrag] = useState(current);
  useEffect(() => {
    listeners.add(setDrag);
    return () => listeners.delete(setDrag);
  }, []);
  return drag;
}

/**
 * A place where something can be dropped. "problemOf(drag)" returns '' when the drag can be dropped here.
 * "onDrop(drag)" does it. "onLongHover" is called when the drag stays over the place, to unfold a folder.
 * "effect" is "move" or "copy". Returns { isOver, dropProps }.
 */
export function useDropTarget({ problemOf, onDrop, onLongHover, effect = 'move' }) {
  const [isOver, setIsOver] = useState(false);
  const timer = useRef(null);
  const canTake = () => Boolean(current) && !problemOf(current);

  const leave = () => {
    clearTimeout(timer.current);
    setIsOver(false);
  };
  // A drag that ends with Escape or outside of the page leaves no highlighted place behind
  useEffect(() => {
    const resetAtEnd = drag => {
      if (drag) return;
      clearTimeout(timer.current);
      setIsOver(false);
    };
    listeners.add(resetAtEnd);
    return () => {
      listeners.delete(resetAtEnd);
      clearTimeout(timer.current);
    };
  }, []);

  const dropProps = {
    onDragEnter: event => {
      if (!canTake()) return;
      event.preventDefault();
      if (!isOver && onLongHover) {
        clearTimeout(timer.current);
        timer.current = setTimeout(onLongHover, UNFOLD_AFTER_MS);
      }
      setIsOver(true);
    },
    onDragOver: event => {
      if (!canTake()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = effect;
    },
    onDragLeave: event => {
      if (!event.currentTarget.contains(event.relatedTarget)) leave();
    },
    onDrop: event => {
      const drag = current;
      leave();
      if (!drag || problemOf(drag)) return;
      event.preventDefault();
      event.stopPropagation();
      endDrag();
      onDrop(drag);
    },
  };
  return { isOver, dropProps };
}
