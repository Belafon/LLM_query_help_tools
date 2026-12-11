import pressFocused from './pressFocused';

function show(html) {
  document.body.innerHTML = html;
  const pressed = [];
  document.querySelectorAll('button').forEach(button => button.addEventListener('click', () => pressed.push(button.textContent)));
  return pressed;
}

test('the prompt box sends the prompt and never answers a question above it', () => {
  const pressed = show(`
    <div data-part="prompt">
      <section data-part="question"><button>Allow</button><button data-sends-text>Send this answer</button></section>
      <textarea></textarea><button data-sends-text>Send</button>
    </div>`);
  pressFocused(document.querySelector('textarea'));
  expect(pressed).toEqual(['Send']);
});

test('a choice is chosen, and a second press does not start anything', () => {
  const pressed = show('<div data-part="newSession"><input type="radio"><button data-sends-text>Start Claude</button></div>');
  const choice = document.querySelector('input');
  pressFocused(choice);
  expect(choice.checked).toBe(true);
  pressFocused(choice);
  expect(pressed).toEqual([]);
});

test('does nothing on a region, for example on a whole question', () => {
  const pressed = show('<section tabindex="-1"><button>Allow</button></section>');
  pressFocused(document.querySelector('section'));
  expect(pressed).toEqual([]);
});
