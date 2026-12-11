import { useEffect, useRef } from 'react';
import { matchPath, useLocation, useNavigate } from 'react-router-dom';
import { readDesktopOfWindow, saveDesktopOfWindow } from './chat/chatStorage';
import { sendSelection } from './useSelectionChannel';
import { openWindows, showWindows } from './workApi';
import { DESKTOP_ROUTE } from './workPaths';

const OPENING = 'Opening the windows. Please do not type until they are open.';

// Chrome reports this for a window that was started with "--app="
const isAppWindow = () => window.matchMedia('(display-mode: standalone)').matches;
const numberIn = path => matchPath(DESKTOP_ROUTE, path)?.params.number;

/**
 * Opens and shows the browser windows of the desktops. "tell" shows { text } to the user, or hides it with null.
 * "handleLinkClick" is for the whole page: an app window belongs to one desktop, so a link to another desktop shows
 * the windows of that desktop instead of changing this one.
 */
export default function useDesktopWindows(workspace, tell) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isRunning = useRef(false);

  // "My work" can be opened in the window of a desktop, and its links must lead back to this desktop
  useEffect(() => {
    if (numberIn(pathname) && isAppWindow()) saveDesktopOfWindow(pathname);
  }, [pathname]);

  const run = async action => {
    if (isRunning.current) return;
    isRunning.current = true;
    tell({ text: OPENING });
    try {
      tell(await action());
    } catch (error) {
      tell({ text: error.message });
    }
    isRunning.current = false;
  };

  const selectTaskOf = (link, number) => {
    const searchParams = new URLSearchParams(link.search);
    const task = searchParams.get('task');
    if (task) sendSelection(workspace, number, task, searchParams.get('session'));
  };

  const show = (link, number) => run(async () => {
    const { ok, message } = await showWindows(workspace, number);
    selectTaskOf(link, number);
    return ok ? null : { text: message };
  });

  const handleLinkClick = event => {
    const link = event.target.closest('a[href]');
    const number = link && numberIn(link.pathname);
    if (!number || event.button || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;

    const isApp = isAppWindow();
    const ownPath = numberIn(pathname) ? pathname : isApp && readDesktopOfWindow();
    if (ownPath && numberIn(ownPath) === number) {
      if (link.pathname === ownPath) return;
      event.preventDefault();
      // Coming back from "My work", this window asks the other one what is selected, so that one must know it first
      if (pathname !== ownPath) selectTaskOf(link, number);
      if (link.search || pathname !== ownPath) navigate(ownPath + link.search);
    } else if (isApp) {
      event.preventDefault();
      show(link, number);
    }
  };

  return {
    handleLinkClick,
    /** Without a number: the windows of all desktops. */
    openWindows: number => run(async () => ({ text: (await openWindows(workspace, number)).message })),
  };
}
