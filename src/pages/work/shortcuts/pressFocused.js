import { isTextField } from './textField';

/**
 * Sends what the user wrote: the form around the field, or the button of exactly this part. A question of Claude can
 * stand inside the same element as the prompt box, and its button must not be pressed from there.
 */
function sendText(field) {
  if (field.form) {
    field.form.requestSubmit();
    return;
  }
  const part = field.closest('[data-part]');
  const buttons = [...(part?.querySelectorAll('[data-sends-text]') || [])];
  buttons.find(button => button.closest('[data-part]') === part)?.click();
}

/** Does what Enter does, and only for the element that has the focus. A choice is chosen first. */
export default function pressFocused(element) {
  if (isTextField(element)) sendText(element);
  else if (element.matches('input[type="radio"]') && element.checked) element.form?.requestSubmit();
  else if (element.matches('a[href], button, input[type="radio"], input[type="checkbox"]')) element.click();
}
