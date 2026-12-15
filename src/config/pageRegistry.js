import FileProcessor from '../pages/FileProcessor';
import PowerShellManager from '../pages/PowerShellManager';
import HotkeyManager from '../pages/HotkeyManager';
import WorkspaceManager from '../pages/WorkspaceManager';
import PathManager from '../pages/PathManager';
import SecretManager from '../pages/SecretManager';
import ReviewViewer from '../pages/ReviewViewer';
import WorkPage from '../pages/work/WorkPage';
import DesktopPage from '../pages/work/DesktopPage';
import { DESKTOP_ROUTE } from '../pages/work/workPaths';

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
  // Add more pages here as you create them
  // Example:
  // {
  //   path: '/settings',
  //   name: 'Settings',
  //   component: Settings,
  // }
];

export default pageRegistry;