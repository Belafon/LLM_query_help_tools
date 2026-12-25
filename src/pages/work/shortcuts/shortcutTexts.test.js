import { describeHints, SHORTCUT_GROUPS } from './shortcutTexts';

const toLine = focus => describeHints(focus).map(({ keys, text }) => `${keys} ${text}`).join(' · ');

test('names the parts that are really there', () => {
  const neighbours = { left: null, down: null, up: 'tabs', right: 'task' };
  expect(toLine({ place: 'part', part: 'taskList', neighbours }))
    .toBe("J K next, previous task · Ctrl+' open it · Alt+K to the tabs at the top · Alt+L to the task · ? all shortcuts");
});

test('while the user writes there are no letters alone', () => {
  const neighbours = { left: 'task', up: 'question' };
  expect(toLine({ place: 'part', part: 'prompt', control: 'text', neighbours }))
    .toBe("Ctrl+Enter send the prompt · Alt+H to the task · Alt+K to the question of Claude · Ctrl+H J K L move the text cursor");
});

test('every line of a group in the dialog has its own keys', () => {
  SHORTCUT_GROUPS.forEach(({ shortcuts }) => {
    expect(new Set(shortcuts.map(({ keys }) => keys)).size).toBe(shortcuts.length);
  });
});
