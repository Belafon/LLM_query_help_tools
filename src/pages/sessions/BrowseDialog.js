import React, { useEffect, useId, useState } from 'react';
import WorkDialog from '../work/WorkDialog';
import { lastPartOf, shortenPath } from './references';
import { browse } from './sessionsApi';

// "roots" and "known" can be plain paths or { path, name }
const toPlace = item => (typeof item === 'string' ? { path: item, name: item } : { path: item.path, name: item.name || item.label || item.path });

const MAX_KNOWN = 12;

/**
 * Walks through the folders on the disk of the backend, on Windows and Linux alike. "onChoose({ path, isFolder })"
 * gets the folder that is shown, or a file that was clicked. "chosen" is that choice.
 */
export const FolderBrowser = ({ withFiles, startPath, chosen, onChosenChange }) => {
  const [place, setPlace] = useState(null);
  const [quick, setQuick] = useState({ roots: [], known: [] });
  const [pathText, setPathText] = useState(startPath || '');
  const [problem, setProblem] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const pathId = useId();

  const go = async path => {
    setIsLoading(true);
    setProblem('');
    try {
      const answer = await browse(path, withFiles);
      setPlace(answer);
      setPathText(answer.path || '');
      if (answer.roots?.length || answer.known?.length) {
        setQuick({ roots: (answer.roots || []).map(toPlace), known: (answer.known || []).map(toPlace).slice(0, MAX_KNOWN) });
      }
      onChosenChange(answer.path ? { path: answer.path, isFolder: true } : null);
    } catch (error) {
      setProblem(error.message);
    }
    setIsLoading(false);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { go(startPath || ''); }, []);

  const entries = [...(place?.entries || [])].sort((a, b) => Number(b.isFolder) - Number(a.isFolder));

  return (
    <div className="lib-browser">
      {quick.roots.length > 0 && (
        <div className="lib-browser-quick" data-item="roots">
          <span className="work-small">Start at</span>
          {quick.roots.map(root => (
            <button key={root.path} type="button" className="work-button" onClick={() => go(root.path)}>{root.name}</button>
          ))}
        </div>
      )}
      {quick.known.length > 0 && (
        <details className="lib-browser-known">
          <summary>Folders where your sessions ran ({quick.known.length})</summary>
          <ul>
            {quick.known.map(known => (
              <li key={known.path}>
                <button type="button" className="work-link" title={known.path} onClick={() => go(known.path)}>
                  {lastPartOf(known.path)} <span className="work-small">{shortenPath(known.path)}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="lib-browser-path">
        <label htmlFor={pathId} className="work-sr-only">Path</label>
        <input
          id={pathId}
          value={pathText}
          spellCheck={false}
          placeholder="Type or paste a path, then press Enter"
          onChange={event => setPathText(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.ctrlKey) return;
            event.preventDefault();
            go(pathText.trim());
          }}
        />
        <button type="button" className="work-button" onClick={() => go(pathText.trim())}>Go</button>
        <button type="button" className="work-button" aria-disabled={!place?.parent} onClick={() => place?.parent && go(place.parent)}>Up</button>
      </div>
      <div role="alert">{problem && <p className="work-failure">{problem}</p>}</div>
      {isLoading && <p className="work-small" role="status">Loading…</p>}
      {place?.path && (
        <ul className="lib-browser-entries" aria-label={`Content of ${place.path}`}>
          {entries.length === 0 && <li className="work-small">{withFiles ? 'This folder is empty.' : 'This folder has no subfolders.'}</li>}
          {entries.map(entry => (
            <li key={entry.path}>
              <button
                type="button"
                className={`lib-browser-entry ${entry.isFolder ? 'lib-browser-folder' : ''}`}
                aria-pressed={!entry.isFolder ? chosen?.path === entry.path : undefined}
                title={entry.path}
                onClick={() => (entry.isFolder ? go(entry.path) : onChosenChange({ path: entry.path, isFolder: false }))}
              >
                {entry.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

/** A dialog around FolderBrowser. "onChoose({ path, isFolder })". */
const BrowseDialog = ({ title, withFiles, startPath, onChoose, onClose }) => {
  const [chosen, setChosen] = useState(null);
  const label = !chosen ? 'Choose' : chosen.isFolder ? `Choose ${lastPartOf(chosen.path)}` : `Choose the file ${lastPartOf(chosen.path)}`;
  return (
    <WorkDialog
      title={title}
      confirmLabel={label}
      isConfirmDisabled={!chosen}
      onConfirm={() => {
        onClose();
        onChoose(chosen);
      }}
      onClose={onClose}
    >
      <FolderBrowser withFiles={withFiles} startPath={startPath} chosen={chosen} onChosenChange={setChosen} />
    </WorkDialog>
  );
};

export default BrowseDialog;
