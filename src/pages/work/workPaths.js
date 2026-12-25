import { createSearchParams } from 'react-router-dom';

export const DESKTOP_NUMBERS = [1, 2, 3, 4];

/** "side" is "main" (tasks) or "side" (chat) for one window per monitor. Without it, the page shows both. */
export const DESKTOP_ROUTE = '/w/:workspace/desktop/:number/:side?';

export const workPath = workspace => `/w/${encodeURIComponent(workspace)}/work`;

export const REVIEWS_ROUTE = '/w/:workspace/reviews';
export const reviewsPath = workspace => `/w/${encodeURIComponent(workspace)}/reviews`;

/** "session" is what the chat column shows, see useOpenChat. */
export function desktopPath(workspace, number, taskKey, session) {
  const path = `/w/${encodeURIComponent(workspace)}/desktop/${number}`;
  // Keys of joined tasks contain "+", which means a space in an address unless it is encoded.
  return taskKey ? `${path}?${createSearchParams({ task: taskKey, ...(session && { session }) })}` : path;
}
