import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme, screen } from 'electron';
import { APP_NAME, UI_ORIGIN } from '../shared/app.ts';
import { colors } from '../shared/colors.ts';
import { devServerUrl } from './security.ts';
import type { SettingsService, WindowState } from './services/settings.ts';

const DEFAULT_SIZE = { width: 1280, height: 800 };
const MIN_SIZE = { width: 800, height: 500 };

/** True if enough of the title bar is on a connected screen to grab it. */
function isReachable(state: WindowState): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlap =
      Math.min(state.x + state.width, workArea.x + workArea.width) - Math.max(state.x, workArea.x);
    return overlap >= 100 && state.y >= workArea.y && state.y < workArea.y + workArea.height - 40;
  });
}

/** Shown until the page is there, so that no other theme flashes up. */
const background = () => colors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].canvas;

export function createWindow(settings: SettingsService, isInBackground: boolean): BrowserWindow {
  const saved = settings.getWindowState();
  const size = saved ? { width: saved.width, height: saved.height } : DEFAULT_SIZE;
  const position = saved && isReachable(saved) ? { x: saved.x, y: saved.y } : {};

  const window = new BrowserWindow({
    ...size,
    ...position,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: APP_NAME,
    show: false,
    backgroundColor: background(),
    ...(process.platform === 'linux' &&
      app.isPackaged && { icon: join(process.resourcesPath, 'icon.png') }),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      // Chromium downloads dictionaries from the internet on Windows.
      spellcheck: false,
      // Background windows are slowed down otherwise, which would make tests unreliable.
      backgroundThrottling: !isInBackground,
    },
  });
  // Tests send their own clicks. Those of whoever uses the computer would disturb them.
  if (isInBackground) window.setIgnoreMouseEvents(true);
  // This would also show the window.
  if (saved?.maximized && !isInBackground) window.maximize();
  window.once('ready-to-show', () => {
    // Tests work with a window that nobody sees. Windows hardly draws one that is hidden.
    if (!isInBackground) window.show();
    else if (process.platform === 'win32') window.showInactive();
  });

  // Seen for a moment while the window grows.
  const recolor = () => window.setBackgroundColor(background());
  nativeTheme.on('updated', recolor);
  window.once('closed', () => nativeTheme.off('updated', recolor));

  const saveState = () => {
    if (window.isDestroyed()) return;
    settings.setWindowState({ ...window.getNormalBounds(), maximized: window.isMaximized() });
  };
  let timer: NodeJS.Timeout | undefined;
  const saveSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(saveState, 400);
  };
  window.on('resize', saveSoon);
  window.on('move', saveSoon);
  window.on('close', () => {
    clearTimeout(timer);
    saveState();
  });

  void window.loadURL(devServerUrl ?? `${UI_ORIGIN}/index.html`);
  return window;
}
