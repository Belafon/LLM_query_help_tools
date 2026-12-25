import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { describeMoment } from './workTexts';

// For each task or change, the time of its newest news when the user last opened it. All windows share it.
const storageKey = (workspace, kind) => `work.seenNews.${workspace}.${kind}`;

function readSeen(key) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeSeen(key, seen) {
  try {
    localStorage.setItem(key, JSON.stringify(seen));
  } catch {}
}

const timeOf = value => Date.parse(value || '') || 0;

/**
 * Tells which tasks or changes have news: somebody else wrote after the user last opened them. "kind" is "tasks" or
 * "reviews", "items" the loaded ones with { key, newsAt }. The first time everything counts as seen, so that the page
 * does not start with every row marked.
 */
export function useSeenNews(workspace, kind, items) {
  const key = storageKey(workspace, kind);
  const [seen, setSeen] = useState(() => readSeen(key));

  useEffect(() => {
    const onStorage = event => {
      if (event.key === key) setSeen(readSeen(key));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);

  const hasItems = Boolean(items);
  useEffect(() => {
    if (seen || !hasItems) return;
    const first = Object.fromEntries(items.map(item => [item.key, item.newsAt || '']));
    writeSeen(key, first);
    setSeen(first);
  }, [seen, hasItems, items, key]);

  const isNew = useCallback(item => Boolean(seen && item?.newsAt && timeOf(item.newsAt) > timeOf(seen[item.key])), [seen]);
  const markSeen = useCallback(item => {
    if (!item?.newsAt) return;
    // Another window may have written in the meantime
    const current = readSeen(key) || {};
    if (timeOf(current[item.key]) >= timeOf(item.newsAt)) return;
    const next = { ...current, [item.key]: item.newsAt };
    writeSeen(key, next);
    setSeen(next);
  }, [key]);
  return { isNew, markSeen };
}

export const NewsContext = createContext({ isNew: () => false, markSeen: () => {} });

export const useNews = () => useContext(NewsContext);

/** Marks what is shown as seen, also when newer news arrive while it is open. */
export function useMarkSeen(item) {
  const { markSeen } = useNews();
  const newsAt = item?.newsAt;
  useEffect(() => {
    if (item) markSeen(item);
    // Only a new time of the news counts, not a new object with the same news
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.key, newsAt, markSeen]);
}

/** "New" while somebody else wrote after the user last opened it. The tooltip says who and when. */
export const NewMark = ({ item }) => {
  const { isNew } = useNews();
  if (!isNew(item)) return null;
  return <span className="work-new" title={`${item.newsBy || 'Somebody'}, ${describeMoment(item.newsAt)}`}>New</span>;
};
