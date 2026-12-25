// Scrolling by keys glides instead of jumping, unless the user asked the system for less motion.

// The browser can end a smooth scroll without saying so, so a remembered goal counts only this long
const GOAL_KEPT_MS = 1500;

// Where the smooth scroll that still runs ends. A key pressed during it goes on from there, so fast presses add up.
let goal = null;

const forgetGoal = () => {
  goal = null;
};

export const scrollBehavior = () => (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

/** How far "frame" still moves until its smooth scroll ends: positive downwards. */
export function remainingScroll(frame) {
  return goal?.frame === frame && goal.until > Date.now() ? goal.top - frame.scrollTop : 0;
}

/** Scrolls "frame" by "top" pixels, from where a running smooth scroll ends. */
export function scrollSmoothly(frame, top) {
  const behavior = scrollBehavior();
  const end = frame.scrollHeight - frame.clientHeight;
  const target = Math.max(0, Math.min(frame.scrollTop + remainingScroll(frame) + top, end));
  forgetGoal();
  if (Math.abs(target - frame.scrollTop) < 1) return;
  frame.scrollTo({ top: target, behavior });
  if (behavior !== 'smooth') return;
  goal = { frame, top: target, until: Date.now() + GOAL_KEPT_MS };
  frame.addEventListener('scrollend', forgetGoal, { once: true });
}

/** Brings "element" into view with the least movement. */
export function scrollIntoViewSmoothly(element) {
  forgetGoal();
  element.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
}
