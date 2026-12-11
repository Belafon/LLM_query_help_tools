import findNeighbour from './findNeighbour';

const area = (name, left, right) => ({ name, rect: { left, right } });
const goFrom = (areas, name) => (direction, visited) => (
  findNeighbour(areas, areas.findIndex(candidate => candidate.name === name), direction, visited)
);

const list = area('taskList', 0, 200);
const tabs = area('tabs', 0, 1500);
const chatColumn = [area('chat', 900, 1500), area('question', 910, 1490), area('prompt', 900, 1500)];

// The sessions stand below the task
const usual = [tabs, list, area('task', 200, 880), area('task', 200, 880), area('sessions', 200, 880), ...chatColumn];
// The sessions stand to the right of the subtasks
const wide = [tabs, list, area('task', 200, 880), area('task', 200, 520), area('sessions', 560, 880), ...chatColumn];

test('goes from column to column', () => {
  expect(goFrom(usual, 'taskList')('right')).toBe('task');
  expect(goFrom(usual, 'task')('right')).toBe('chat');
  expect(goFrom(usual, 'task')('left')).toBe('taskList');
  expect(goFrom(usual, 'task')('down')).toBe('sessions');
  expect(goFrom(usual, 'taskList')('left')).toBeNull();
});

test('an open question is between the prompt box and the chat', () => {
  expect(goFrom(usual, 'prompt')('up')).toBe('question');
  expect(goFrom(usual, 'question')('up')).toBe('chat');
  expect(goFrom(usual, 'chat')('down')).toBe('question');
  expect(goFrom(usual.filter(({ name }) => name !== 'question'), 'prompt')('up')).toBe('chat');
});

test('comes back to the part where the user was when several are next to it', () => {
  expect(goFrom(usual, 'prompt')('left')).toBe('task');
  expect(goFrom(usual, 'prompt')('left', ['prompt', 'sessions', 'task'])).toBe('sessions');
  expect(goFrom(usual, 'tabs')('down', ['tabs', 'chat'])).toBe('chat');
});

test('in a wide page the sessions are to the right of the subtasks', () => {
  const fromSubtasks = direction => findNeighbour(wide, 3, direction);
  expect(fromSubtasks('right')).toBe('sessions');
  expect(goFrom(wide, 'sessions')('left')).toBe('task');
  expect(goFrom(wide, 'sessions')('right')).toBe('chat');
});

test('hidden parts are skipped', () => {
  const withoutChat = usual.slice(0, 5);
  const chatCoversTask = [tabs, list, ...chatColumn];
  expect(goFrom(withoutChat, 'task')('right')).toBeNull();
  expect(goFrom(chatCoversTask, 'prompt')('left')).toBe('taskList');
  expect(goFrom(chatCoversTask, 'taskList')('right')).toBe('chat');
});
