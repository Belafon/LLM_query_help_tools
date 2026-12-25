import React, { useState } from 'react';
import { SHOW_ALL_KEYS } from '../work/shortcuts/shortcutTexts';
import { StatusLabel } from '../work/TaskRow';
import { useLibraryPage } from './pageState';
import { cancelSorting, startSorting } from './sessionsApi';
import { describeSortProgress, estimateSortTokens } from './sessionsTexts';

const FIRST_HIT = '[data-part="folder"] [data-item] [data-item-main], [data-part="folder"] [data-item] a[href]';

const SearchField = () => {
  const { query, setQuery, searchRef, requestFocus } = useLibraryPage();
  return (
    <div className="lib-search" role="search">
      <input
        ref={searchRef}
        type="search"
        value={query}
        placeholder="Search sessions, folders, task numbers…"
        aria-label="Search sessions, folders, task numbers and other references"
        aria-keyshortcuts="/"
        spellCheck={false}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            setQuery('');
          } else if (event.key === 'Escape') {
            event.currentTarget.blur();
          } else if (event.key === 'Enter' && query.trim()) {
            event.preventDefault();
            requestFocus(FIRST_HIT);
          }
        }}
      />
      {!query && <kbd className="lib-search-key" aria-hidden="true" title="Press / to search">/</kbd>}
    </div>
  );
};

/** "Sort new sessions (12)", or the progress while Claude sorts. The page stays usable meanwhile. */
const SortControl = () => {
  const { sort, setSort, unsortedCount, notices } = useLibraryPage();
  const [isAsking, setIsAsking] = useState(false);

  const ask = async (send, onAnswer) => {
    setIsAsking(true);
    try {
      onAnswer(await send());
    } catch (error) {
      notices.show({ text: error.message, isBad: true });
    }
    setIsAsking(false);
  };

  if (sort?.isRunning) {
    return (
      <span className="lib-sort">
        <span role="status"><StatusLabel kind="working">{describeSortProgress(sort)}</StatusLabel></span>
        {!sort.isCancelling && (
          <button
            type="button"
            className="work-link"
            aria-disabled={isAsking}
            title="Claude finishes the part it works on, and keeps what it sorted so far"
            onClick={() => !isAsking && ask(cancelSorting, answer => setSort(current => ({ ...current, isCancelling: true, ...answer })))}
          >
            Stop sorting
          </button>
        )}
      </span>
    );
  }
  if (!unsortedCount) return null;
  return (
    <button
      type="button"
      className="work-button"
      aria-disabled={isAsking}
      title={`Claude places them into folders. It reads only short summaries of the sessions: Sonnet, ${estimateSortTokens(unsortedCount)} of your Claude limit.`}
      onClick={() => !isAsking && ask(startSorting, answer => setSort(answer?.isRunning != null ? answer : { isRunning: true }))}
    >
      {isAsking ? 'Starting…' : `Sort new sessions (${unsortedCount})`}
    </button>
  );
};

/** The bar at the top: search, sorting, and the button that shows the folders in a narrow window. */
const TopBar = () => {
  const { isTreeHidden, setIsTreeHidden, isTreeOut, setIsTreeOut, showShortcuts } = useLibraryPage();
  return (
    <div className="work-top lib-top" data-part="top">
      <button
        type="button"
        className="work-button lib-narrow-only"
        aria-expanded={isTreeOut}
        onClick={() => setIsTreeOut(!isTreeOut)}
      >
        Folders
      </button>
      {isTreeHidden && (
        <button type="button" className="work-link lib-wide-only" onClick={() => setIsTreeHidden(false)}>Show folders</button>
      )}
      <h1 className="lib-title">Sessions</h1>
      <SearchField />
      <div className="work-top-end">
        <SortControl />
        <button type="button" className="work-link" title={`Show all keyboard shortcuts. Key: ${SHOW_ALL_KEYS}`} onClick={showShortcuts}>
          Shortcuts
        </button>
      </div>
    </div>
  );
};

export default TopBar;
