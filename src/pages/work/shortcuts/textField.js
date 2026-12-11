const NOT_FOR_TEXT = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];

export const isTextField = element => Boolean(
  element?.isContentEditable || element?.tagName === 'TEXTAREA'
  || (element?.tagName === 'INPUT' && !NOT_FOR_TEXT.includes(element.type)),
);

const STEPS = {
  left: ['left', 'character'], right: ['right', 'character'], up: ['backward', 'line'], down: ['forward', 'line'],
};
const TEXT_STYLES = [
  'font', 'letterSpacing', 'wordSpacing', 'lineHeight', 'tabSize', 'padding', 'overflowWrap', 'wordBreak',
];

/** The browser does not tell where the text cursor of a field is, so a hidden copy of the field is measured. */
function measureCursor(field, position) {
  const copy = document.createElement('div');
  const cursor = document.createElement('span');
  const style = getComputedStyle(field);
  const isOneLine = field.tagName === 'INPUT';
  TEXT_STYLES.forEach(name => { copy.style[name] = style[name]; });
  Object.assign(copy.style, {
    position: 'fixed',
    top: 0,
    left: 0,
    visibility: 'hidden',
    boxSizing: 'border-box',
    width: isOneLine ? 'max-content' : `${field.clientWidth}px`,
    whiteSpace: isOneLine ? 'pre' : 'pre-wrap',
  });
  copy.append(field.value.slice(0, position), cursor, `${field.value.slice(position)} `);
  document.body.append(copy);
  const { offsetTop: top, offsetLeft: left, offsetHeight: height } = cursor;
  copy.remove();
  return { top, bottom: top + height, left };
}

/** Selection.modify moves the text cursor as the arrow keys do, but it does not scroll. */
function scrollToCursor(field) {
  const position = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
  if (position == null) return;
  const { top, bottom, left } = measureCursor(field, position);
  if (top < field.scrollTop) field.scrollTop = top;
  if (bottom > field.scrollTop + field.clientHeight) field.scrollTop = bottom - field.clientHeight;
  if (left < field.scrollLeft) field.scrollLeft = left;
  if (left > field.scrollLeft + field.clientWidth) field.scrollLeft = left - field.clientWidth;
}

export function moveTextCursor(field, direction, isSelecting) {
  window.getSelection().modify(isSelecting ? 'extend' : 'move', ...STEPS[direction]);
  scrollToCursor(field);
}

/** An edit through the browser itself, so that undo keeps working. */
export const deleteBefore = () => document.execCommand('delete');
