import FileProcessor from '../pages/FileProcessor';
import PowerShellManager from '../pages/PowerShellManager';
import HotkeyManager from '../pages/HotkeyManager';
import WorkspaceManager from '../pages/WorkspaceManager';
import PathManager from '../pages/PathManager';
import SecretManager from '../pages/SecretManager';
import ReviewViewer from '../pages/ReviewViewer';
import WorkPage from '../pages/work/WorkPage';
import DesktopPage from '../pages/work/DesktopPage';
import ReviewsPage from '../pages/work/reviews/ReviewsPage';
import { DESKTOP_ROUTE, REVIEWS_ROUTE } from '../pages/work/workPaths';
import SessionsPage from '../pages/sessions/SessionsPage';
import { FOLDER_ROUTE, SESSIONS_ROUTE } from '../pages/sessions/sessionsAddress';

// Central registry of all pages
const pageRegistry = [
  {
    path: '/',
    name: 'File Processor',
    component: FileProcessor,
  },
  {
    path: '/workspaces',
    name: 'Workspaces',
    component: WorkspaceManager,
  },
  {
    path: '/paths',
    name: 'Path Manager',
    component: PathManager,
  },
  {
    path: '/powershell',
    name: 'PowerShell Manager',
    component: PowerShellManager,
  },
  {
    path: '/hotkeys',
    name: 'Hotkey Manager',
    component: HotkeyManager,
  },
  {
    path: '/secrets',
    name: 'Secret Manager',
    component: SecretManager,
  },
  {
    path: '/reviews',
    name: 'Review Viewer',
    component: ReviewViewer,
  },
  {
    path: '/w/webapi-server/work',
    // The sidebar links to "path". The optional "routePath" also accepts other workspace ids.
    routePath: '/w/:workspace/work',
    name: 'My work',
    component: WorkPage,
  },
  {
    path: DESKTOP_ROUTE,
    name: 'Desktop',
    component: DesktopPage,
    // Opened with the tabs on "My work", so it needs no link of its own.
    isHiddenInSidebar: true,
  },
  {
    path: REVIEWS_ROUTE,
    name: 'Reviews',
    component: ReviewsPage,
    isHiddenInSidebar: true,
  },
  {
    path: SESSIONS_ROUTE,
    name: 'Sessions',
    component: SessionsPage,
  },
  {
    // One folder of the Sessions page. The same component, so that the page stays as it is between folders.
    path: FOLDER_ROUTE,
    name: 'Sessions folder',
    component: SessionsPage,
    isHiddenInSidebar: true,
  },
  // Add more pages here as you create them
  // Example:
  // {
  //   path: '/settings',
  //   name: 'Settings',
  //   component: Settings,
  // }
];

export default pageRegistry;