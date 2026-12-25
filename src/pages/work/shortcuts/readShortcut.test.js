import readShortcut from './readShortcut';

const press = (code, keys = '', other = {}) => ({
  code,
  ctrlKey: keys.includes('Ctrl'),
  altKey: keys.includes('Alt'),
  shiftKey: keys.includes('Shift'),
  metaKey: false,
  ...other,
});

test('in a text field Ctrl moves the text cursor, and Shift selects', () => {
  expect(readShortcut(press('KeyJ', 'Ctrl'), true)).toEqual({ action: 'moveTextCursor', direction: 'down' });
  expect(readShortcut(press('KeyH', 'Ctrl+Shift'), true)).toEqual({ action: 'selectText', direction: 'left' });
  expect(readShortcut(press('Semicolon', 'Ctrl'), true)).toEqual({ action: 'deleteBefore' });
});

test('outside a text field the letters work alone and with Ctrl', () => {
  expect(readShortcut(press('KeyK'), false)).toEqual({ action: 'moveFocus', direction: 'up' });
  expect(readShortcut(press('KeyK', 'Ctrl'), false)).toEqual({ action: 'moveFocus', direction: 'up' });
  expect(readShortcut(press('Semicolon', 'Ctrl'), false)).toBeNull();
});

test('the letters alone and the question mark are only text in a text field', () => {
  expect(readShortcut(press('KeyJ'), true)).toBeNull();
  expect(readShortcut(press('Slash', 'Shift', { key: '?' }), true)).toBeNull();
  expect(readShortcut(press('KeyA', 'Ctrl'), true)).toBeNull();
});

test('Alt goes to another part and Ctrl with the quote presses, everywhere', () => {
  [true, false].forEach(isInTextField => {
    expect(readShortcut(press('KeyL', 'Alt'), isInTextField)).toEqual({ action: 'goToPart', direction: 'right' });
    expect(readShortcut(press('Quote', 'Ctrl'), isInTextField)).toEqual({ action: 'press' });
  });
});

test('Ctrl+Enter sends only in a text field, and Ctrl+Shift+Enter does nothing', () => {
  expect(readShortcut(press('Enter', 'Ctrl', { key: 'Enter' }), true)).toEqual({ action: 'press' });
  expect(readShortcut(press('NumpadEnter', 'Ctrl', { key: 'Enter' }), true)).toEqual({ action: 'press' });
  expect(readShortcut(press('Enter', 'Ctrl+Shift', { key: 'Enter' }), true)).toBeNull();
  expect(readShortcut(press('Enter', '', { key: 'Enter' }), true)).toBeNull();
  expect(readShortcut(press('Enter', 'Ctrl', { key: 'Enter' }), false)).toBeNull();
});

test('the question mark is found on an English and on a Czech keyboard', () => {
  expect(readShortcut(press('Slash', 'Shift', { key: '?' }), false)).toEqual({ action: 'showAll' });
  expect(readShortcut(press('Comma', 'Shift', { key: '?' }), false)).toEqual({ action: 'showAll' });
});

test('leaves Ctrl+Alt, AltGr, the Windows key and composed characters alone', () => {
  expect(readShortcut(press('KeyL', 'Ctrl+Alt'), false)).toBeNull();
  expect(readShortcut(press('KeyL', '', { metaKey: true }), false)).toBeNull();
  expect(readShortcut(press('KeyJ', 'Ctrl', { isComposing: true }), true)).toBeNull();
  expect(readShortcut(press('KeyJ', '', { keyCode: 229 }), false)).toBeNull();
});
