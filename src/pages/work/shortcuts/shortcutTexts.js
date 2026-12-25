const KEYS = {
  moveTextCursor: 'Ctrl+H J K L',
  selectText: 'Ctrl+Shift+H J K L',
  deleteBefore: 'Ctrl+;',
  press: "Ctrl+'",
  send: 'Ctrl+Enter',
  items: 'J K',
  sideways: 'H L',
  parts: 'Alt+H J K L',
  close: 'Escape',
  showAll: '?',
  windowsDesktops: 'Ctrl+Alt+H L',
  windows: 'Ctrl+Alt+J K',
};

/** The list of all shortcuts for the dialog. The hints below take their keys from the same place. */
export const SHORTCUT_GROUPS = [
  {
    title: 'Writing in a text field',
    shortcuts: [
      { keys: KEYS.moveTextCursor, text: 'Move the text cursor left, down, up, right' },
      { keys: KEYS.selectText, text: 'Move the text cursor and select the text on the way' },
      { keys: KEYS.deleteBefore, text: 'Delete the character before the text cursor' },
      { keys: `${KEYS.send} or ${KEYS.press}`, text: 'Send the prompt, start Claude, or confirm the dialog' },
    ],
  },
  {
    title: 'Moving on the page',
    shortcuts: [
      { keys: KEYS.parts, text: 'Go to the part of the page on the left, below, above, on the right. For example from the task list to the task, or from the prompt box up to a question of Claude' },
      { keys: KEYS.items, text: 'Next, previous task, session, message or button. With Ctrl they do the same. In a text field, Alt+J leaves it' },
      { keys: KEYS.sideways, text: 'Close, open the details. Without details: the button on the left, on the right. With Ctrl they do the same' },
      { keys: KEYS.press, text: 'Open, press or choose what has the blue frame, as Enter does' },
      { keys: KEYS.close, text: 'Close a menu or a dialog' },
      { keys: KEYS.showAll, text: 'Show this list. Works only outside a text field' },
    ],
  },
  {
    title: 'Windows and desktops, everywhere on this PC',
    shortcuts: [
      { keys: KEYS.windowsDesktops, text: 'Previous, next Windows desktop' },
      { keys: KEYS.windows, text: 'Next, previous window on this desktop' },
    ],
  },
];

/** For the button that sends a text: the shortcut finds it, and its tooltip names the shortcut. */
export const SENDS_TEXT = { 'data-sends-text': '', title: `Shortcut while you write: ${KEYS.send}` };
export const SEND_KEYS = KEYS.send;
export const SHOW_ALL_KEYS = KEYS.showAll;

// ---------- hints ----------

const PART_NAMES = {
  tabs: 'the tabs at the top',
  workList: 'the task list',
  taskList: 'the task list',
  task: 'the task',
  sessions: 'the sessions',
  chat: 'the chat',
  newSession: 'the new session',
  question: 'the question of Claude',
  prompt: 'the prompt box',
  message: 'the message at the bottom',
  // The Sessions page
  top: 'the search at the top',
  sessionTree: 'the folders',
  folder: 'the folder',
};

const DIRECTION_LETTERS = { left: 'H', down: 'J', up: 'K', right: 'L' };

const items = text => ({ keys: KEYS.items, text: `next, previous ${text}` });
const details = text => ({ keys: 'L H', text });
const press = text => ({ keys: KEYS.press, text });
// In a text field
const send = text => ({ keys: KEYS.send, text });
const PRESS_BUTTON = press('press the button');
const CLOSE = { keys: KEYS.close, text: 'close' };
const SHOW_ALL = { keys: KEYS.showAll, text: 'all shortcuts' };
const MOVE_TEXT_CURSOR = { keys: KEYS.moveTextCursor, text: 'move the text cursor' };

const PART_HINTS = {
  tabs: [{ keys: KEYS.sideways, text: 'previous, next tab' }, press('open it')],
  workList: [items('task'), details('show, hide the details'), press('open or press')],
  taskList: [items('task'), press('open it')],
  task: [items('button or subtask'), details('open, close a subtask'), press('open or press')],
  sessions: [items('session'), { keys: KEYS.sideways, text: 'its other buttons' }, PRESS_BUTTON],
  chat: [items('message'), details('show, hide the details of a step')],
  newSession: [items('field'), press('choose or press')],
  sessionTree: [items('folder'), details('unfold, fold'), press('show its sessions')],
  folder: [items('session or button'), { keys: KEYS.sideways, text: 'its other buttons' }, press('open or press')],
};

const WRITING_HINTS = {
  prompt: send('send the prompt'),
  newSession: send('start Claude'),
  question: send('send to Claude'),
};

function findItemHints(part, control) {
  if (control === 'select-one') return [items('field'), { keys: KEYS.sideways, text: 'previous, next choice' }];
  if (control === 'radio' || control === 'checkbox') return [items('answer'), press('choose it')];
  return PART_HINTS[part] || [items('button'), PRESS_BUTTON];
}

function describeDialogHints(control) {
  if (control === 'text') return [send('confirm'), { keys: 'Alt+J K', text: 'next, previous field' }, CLOSE];
  return [items('field'), press('choose or press'), CLOSE];
}

/** The same part can be on two sides, for example the task is above and to the left of its sessions. */
function describePartHints(neighbours) {
  const directions = Object.keys(neighbours).filter(direction => neighbours[direction]);
  const names = [...new Set(directions.map(direction => neighbours[direction]))];
  return names.map(name => {
    const letters = directions.filter(direction => neighbours[direction] === name).map(direction => DIRECTION_LETTERS[direction]);
    return { keys: `Alt+${letters.join(' ')}`, text: `to ${PART_NAMES[name]}` };
  });
}

/**
 * The few shortcuts for what has the focus, as a list of { keys, text }. "place" is "part", "dialog", "menu" or "none",
 * "part" its name, "control" the type of the focused element and "neighbours" the names of the parts by direction.
 */
export function describeHints({ place, part, control, neighbours }) {
  if (place === 'menu') return [items('entry'), press('choose it'), CLOSE];
  if (place === 'dialog') return describeDialogHints(control);
  if (place === 'none') return part ? [{ keys: 'J', text: `go to ${PART_NAMES[part]}` }, SHOW_ALL] : [SHOW_ALL];

  const partHints = describePartHints(neighbours);
  if (control === 'text') return [WRITING_HINTS[part] || send('send'), ...partHints, MOVE_TEXT_CURSOR];
  return [...findItemHints(part, control), ...partHints, SHOW_ALL];
}
