import findNeighbour from './findNeighbour';
import { remainingScroll, scrollIntoViewSmoothly, scrollSmoothly } from './smoothScroll';
import { isTextField } from './textField';

/*
 * How the components describe a page:
 *   data-part="name"     a part of the page. One part can consist of several elements.
 *   data-part-start      where the focus goes when the user comes into this part for the first time. On an element
 *                        around controls, for example the newest answer of Claude, its first control.
 *   data-starts-at-end   the same for a list whose last entry is the interesting one
 *   data-item="key"      controls that belong together, J and K go over them in one step. With a key the focus finds
 *                        the item again after it moved to another place of the page.
 *   data-item-main       the control of an item that J and K go to, otherwise its first one
 *   data-item-toggle     a button of the item that H and L press to close and open it, for an item whose main
 *                        control does something else, such as a folder of a tree that opens with its name
 *   data-scrolls         J and K scroll a long item in here to its end before they go on
 *   data-menu            an open menu together with its button
 */
const CONTROLS = 'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, [data-item][tabindex]';
// "sessionTree" and "folder" are the parts of the Sessions page, which has none of the others
const FIRST_PARTS = ['workList', 'taskList', 'sessionTree', 'task', 'folder', 'sessions', 'chat', 'newSession'];
const STEPS = { left: -1, down: 1, up: -1, right: 1 };

const isReachable = element => element.checkVisibility({ visibilityProperty: true }) && !element.closest('[inert]');
const findControls = scope => [...scope.querySelectorAll(CONTROLS)].filter(isReachable);
const partOf = element => element.closest('[data-part]');
const nameOfPart = element => partOf(element)?.dataset.part;
const itemOf = control => control.closest('[data-item]') || control;
const listItems = controls => [...new Set(controls.map(itemOf))];

function mainControlOf(item, controls) {
  const own = controls.filter(control => itemOf(control) === item);
  return own.find(control => 'itemMain' in control.dataset) || own[0];
}

function focusOn(control) {
  control.focus({ preventScroll: true, focusVisible: true });
  scrollIntoViewSmoothly(control);
}

/** Prefers an item, because buttons above a list, for example "Refresh", are not what the user comes for. */
function findStart(controls) {
  const firstItem = controls.map(control => control.closest('[data-item]')).find(Boolean);
  return controls.find(control => control.closest('[data-part-start]'))
    || controls.find(control => control.hasAttribute('aria-current'))
    || controls.findLast(control => control.closest('[data-starts-at-end]'))
    || (firstItem && mainControlOf(firstItem, controls))
    || controls[0];
}

// ---------- inside of a part ----------

/** Returns false when the item is visible to its end already, also once a smooth scroll that still runs ends. */
function scrollWithin(item, step) {
  const frame = item.closest('[data-scrolls]');
  if (!frame) return false;
  const [shown, whole] = [frame.getBoundingClientRect(), item.getBoundingClientRect()];
  const remaining = remainingScroll(frame);
  const above = (item === frame ? frame.scrollTop : shown.top - whole.top) + remaining;
  const below = (item === frame ? frame.scrollHeight - frame.clientHeight - frame.scrollTop : whole.bottom - shown.bottom) - remaining;
  const hidden = step > 0 ? below : above;
  if (hidden <= 1) return false;
  scrollSmoothly(frame, step * Math.min(hidden, frame.clientHeight * 0.8));
  return true;
}

function moveToItem(active, controls, step) {
  const items = listItems(controls);
  const index = items.indexOf(itemOf(active));
  if (index !== -1) {
    if (!scrollWithin(items[index], step) && items[index + step]) focusOn(mainControlOf(items[index + step], controls));
    return;
  }
  // The focus is on a region, for example on a whole question of Claude
  const inside = controls.filter(control => active.contains(control));
  if (inside.length) {
    focusOn(findStart(inside));
    return;
  }
  const isBehind = item => active.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING;
  const [before, behind] = [items.findLast(item => !isBehind(item)), items.find(isBehind)];
  const next = step > 0 ? behind : before;
  if (next) focusOn(mainControlOf(next, controls));
}

function isNextToEachOther(control, next, step) {
  if (control.closest('[data-item]') && itemOf(control) === itemOf(next)) return true;
  const [a, b] = [control.getBoundingClientRect(), next.getBoundingClientRect()];
  return a.top < b.bottom && b.top < a.bottom && (b.left - a.left) * step > 0;
}

function chooseOption(select, step) {
  const option = select.options[select.selectedIndex + step];
  if (!option) return;
  select.value = option.value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function moveSideways(active, controls, step) {
  const isMain = mainControlOf(itemOf(active), controls) === active;
  const toggle = (isMain && active.closest('[data-item]')?.querySelector('[data-item-toggle]')) || active;
  const canToggle = toggle.getAttribute('aria-expanded') === (step > 0 ? 'false' : 'true');
  const next = controls.includes(active) && controls[controls.indexOf(active) + step];
  if (isMain && canToggle) toggle.click();
  else if (active.tagName === 'SELECT') chooseOption(active, step);
  else if (next && isNextToEachOther(active, next, step)) focusOn(next);
}

function moveInMenu(menu, active, direction) {
  const button = menu.querySelector('[aria-expanded="true"]');
  if (direction === 'left') {
    focusOn(button);
    button.click();
  }
  if (direction === 'left' || direction === 'right') return;
  const entries = findControls(menu).filter(control => control !== button);
  const index = entries.indexOf(active);
  const next = index === -1 && direction === 'up' ? -1 : index + STEPS[direction];
  focusOn(entries.at(next % entries.length));
}

// ---------- the whole page ----------

/** Moves the real focus of the browser inside "frame", the element around a work page. */
export default function createNavigation(frame) {
  // For every part the control where the user was, and the names of the parts with the last visited one first
  const places = new Map();
  let visitedParts = [];
  let focused = null;

  const findActive = () => (
    frame.contains(document.activeElement) && document.activeElement !== frame ? document.activeElement : null
  );
  const findDialog = () => frame.querySelector('dialog[open]');
  const findMenu = active => active?.closest('[data-menu]');
  const controlsOfPart = name => findControls(frame).filter(control => nameOfPart(control) === name);

  function findAreas() {
    const elements = new Set(findControls(frame).map(partOf).filter(Boolean));
    return [...elements].map(element => ({
      element, name: element.dataset.part, rect: element.getBoundingClientRect(),
    }));
  }

  function findAgain({ control: last, key }, controls) {
    const own = key ? controls.filter(control => itemOf(control).dataset.item === key) : [];
    return own.find(control => control.className === last.className) || (own[0] && mainControlOf(itemOf(own[0]), own));
  }

  /** Where the user was in this part, or where it starts. */
  function findPlace(name) {
    const controls = controlsOfPart(name);
    const place = places.get(name);
    if (controls.includes(place?.control)) return place.control;
    return (place && findAgain(place, controls)) || findStart(controls);
  }

  function goTo(name) {
    const control = findPlace(name);
    if (control) focusOn(control);
  }

  function findFirstPart() {
    const names = findAreas().map(({ name }) => name);
    return [...visitedParts, ...FIRST_PARTS].find(name => names.includes(name)) ?? names[0];
  }

  function moveFocus(direction) {
    const active = findActive();
    const dialog = findDialog();
    const menu = findMenu(active);
    const part = active && nameOfPart(active);
    if (menu) moveInMenu(menu, active, direction);
    else if (!dialog && !part) goTo(findFirstPart());
    else {
      const controls = dialog ? findControls(dialog) : controlsOfPart(part);
      const move = direction === 'left' || direction === 'right' ? moveSideways : moveToItem;
      move(active || dialog, controls, STEPS[direction]);
    }
  }

  /** Starts at the first part when nothing has the focus. */
  function findPartOnSide(direction, areas = findAreas()) {
    const active = findActive();
    const own = active && partOf(active);
    const from = own
      ? areas.findIndex(({ element }) => element === own)
      : areas.findIndex(({ name }) => name === findFirstPart());
    return from === -1 ? null : findNeighbour(areas, from, direction, visitedParts);
  }

  function goToPart(direction) {
    const active = findActive();
    const isVertical = direction === 'up' || direction === 'down';
    const isInDialog = Boolean(findDialog());
    const name = isInDialog ? null : findPartOnSide(direction);
    if (name) goTo(name);
    else if (!isInDialog && !(active && partOf(active))) goTo(findFirstPart());
    // The way out of a text field, where J and K alone write
    else if (isVertical && (isInDialog || isTextField(active))) moveFocus(direction);
  }

  return {
    findActive,
    moveFocus,
    goToPart,

    remember(control) {
      focused = control;
      const part = nameOfPart(control);
      if (!part) return;
      visitedParts = [part, ...visitedParts.filter(name => name !== part)];
      if (!control.matches(CONTROLS)) return;
      const item = itemOf(control);
      places.set(part, { control, key: item.dataset.item, index: listItems(controlsOfPart(part)).indexOf(item) });
    },

    forgetFocused() {
      focused = null;
    },

    /**
     * New data can move a task to another group, and then its old row is gone and the focus with it. When the whole
     * task is gone, the focus goes to the one that took its place.
     */
    restoreFocus() {
      if (!focused || focused.isConnected) return;
      const [part] = visitedParts;
      const place = places.get(part);
      const isLost = place?.control === focused && place.key && document.activeElement === document.body;
      focused = null;
      if (!isLost) return;
      const controls = controlsOfPart(part);
      const items = listItems(controls);
      const control = findAgain(place, controls) || mainControlOf(items[Math.min(place.index, items.length - 1)], controls);
      control?.focus({ preventScroll: true, focusVisible: true });
    },

    /** What the hints need to know: { place, part, control, neighbours }. */
    describeFocus() {
      const active = findActive();
      const control = isTextField(active) ? 'text' : active?.type;
      if (findMenu(active)) return { place: 'menu', control };
      if (findDialog()) return { place: 'dialog', control };
      const part = active && nameOfPart(active);
      if (!part) return { place: 'none', part: findFirstPart() };
      const areas = findAreas();
      const neighbours = Object.keys(STEPS).map(direction => [direction, findPartOnSide(direction, areas)]);
      return { place: 'part', part, control, neighbours: Object.fromEntries(neighbours) };
    },
  };
}
