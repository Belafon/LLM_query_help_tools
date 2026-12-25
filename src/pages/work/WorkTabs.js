import React from 'react';
import { NavLink, useParams } from 'react-router-dom';
import DesktopStrip from './DesktopStrip';
import ProjectSwitch from './ProjectSwitch';
import { SHOW_ALL_KEYS } from './shortcuts/shortcutTexts';
import SmallMenu from './SmallMenu';
import { useWork } from './WorkActions';
import { DESKTOP_NUMBERS, desktopPath, reviewsPath, workPath } from './workPaths';
import { countOf } from './workTexts';

const ShortcutsButton = () => {
  const { showShortcuts } = useWork();
  return (
    <button type="button" className="work-link" title={`Show all keyboard shortcuts. Key: ${SHOW_ALL_KEYS}`} onClick={showShortcuts}>
      Shortcuts
    </button>
  );
};

// The windows are placed by an AutoHotkey script of the backend. The backend accepts only pages of the same PC, so the
// system of the browser is the one of the backend.
const canPlaceWindows = () => /^win/i.test(navigator.userAgentData?.platform || navigator.platform || '');

const WindowsMenu = () => {
  const { openWindows } = useWork();
  const { number } = useParams();
  if (!canPlaceWindows()) return null;
  const actions = [{ label: 'Open the windows of all desktops', run: () => openWindows() }];
  if (number) actions.push({ label: `Open the windows of desktop ${number}`, run: () => openWindows(number) });
  return <SmallMenu label="Windows" actions={actions} />;
};

/** "activeCounts" maps a desktop number to its number of active tasks, or is null while that is unknown. */
const WorkTabs = ({ workspace, activeCounts, children }) => (
  <div className="work-top" data-part="tabs">
    <ProjectSwitch workspace={workspace} />
    <nav className="work-tabs" aria-label="My work, reviews and desktops">
      <NavLink className="work-tab" to={workPath(workspace)}>My work</NavLink>
      <NavLink className="work-tab" to={reviewsPath(workspace)} title="Changes of colleagues that you review">Reviews</NavLink>
      {DESKTOP_NUMBERS.map(number => {
        const count = activeCounts && (activeCounts[number] || 0);
        const countText = activeCounts ? countOf(count, 'active task') : undefined;
        return (
          <NavLink
            key={number}
            className="work-tab"
            to={desktopPath(workspace, number)}
            title={countText}
            aria-label={countText && `Desktop ${number}, ${countText}`}
          >
            <DesktopStrip number={number} /> Desktop {number}{' '}
            {activeCounts && <span className="work-muted">({count})</span>}
          </NavLink>
        );
      })}
    </nav>
    <div className="work-top-end">
      {children}
      <WindowsMenu />
      <ShortcutsButton />
    </div>
  </div>
);

export default WorkTabs;
