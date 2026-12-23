import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '../shared/app.ts';
import type { Command } from '../shared/ipc.ts';

type Item = MenuItemConstructorOptions;

/** The page handles these shortcuts first. The menu shows them and covers clicks. */
export function installMenu(send: (command: Command) => void): void {
  const isMac = process.platform === 'darwin';
  const command = (label: string, name: Command, accelerator?: string): Item => ({
    label,
    ...(accelerator && { accelerator }),
    click: () => send(name),
  });
  const line: Item = { type: 'separator' };
  const settings = command('Settings…', 'open-settings', 'CmdOrCtrl+,');

  const appMenu: Item = {
    label: APP_NAME,
    submenu: [
      { role: 'about', label: `About ${APP_NAME}` },
      line,
      settings,
      line,
      { role: 'hide', label: `Hide ${APP_NAME}` },
      { role: 'hideOthers' },
      { role: 'unhide' },
      line,
      { role: 'quit', label: `Quit ${APP_NAME}` },
    ],
  };
  const developer: Item[] = [line, { role: 'reload' }, { role: 'toggleDevTools' }];

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [appMenu] : []),
      {
        label: 'File',
        submenu: [
          command('New Request', 'new-tab', 'CmdOrCtrl+T'),
          command('New Project…', 'new-project'),
          command('New Workspace…', 'new-workspace'),
          line,
          command('Import…', 'import'),
          line,
          command('Save', 'save', 'CmdOrCtrl+S'),
          command('Close Tab', 'close-tab', 'CmdOrCtrl+W'),
          ...(isMac ? [] : [line, settings, line, { role: 'quit' } as Item]),
        ],
      },
      { role: 'editMenu' },
      {
        label: 'Request',
        submenu: [command('Send', 'send', 'CmdOrCtrl+Enter')],
      },
      {
        label: 'View',
        submenu: [
          command('Command Palette…', 'palette', 'CmdOrCtrl+K'),
          command('Show or Hide Console', 'toggle-console', 'CmdOrCtrl+J'),
          command('Move Response Beside or Below', 'toggle-layout'),
          command('Cookies', 'open-cookies'),
          command('Network', 'open-network'),
          line,
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          line,
          { role: 'togglefullscreen' },
          ...(app.isPackaged ? [] : developer),
        ],
      },
      { role: 'windowMenu' },
    ]),
  );
}
