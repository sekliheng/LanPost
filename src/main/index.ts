import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, nativeTheme } from 'electron';
import { APP_NAME, INTERNAL_NAME } from '../shared/app.ts';
import {
  DatabaseDamagedError,
  listBackups,
  openDatabase,
  setDamagedDatabaseAside,
  type Db,
} from './db/database.ts';
import { registerIpc, sendToWindows } from './ipc/register.ts';
import { installMenu } from './menu.ts';
import { profileFolder, readProfile } from './profile.ts';
import { lockDownWebContents, registerUiScheme, serveUi } from './security.ts';
import { createServices } from './services/index.ts';
import { createWindow } from './window.ts';

/** Checks that a packaged build opens its database and shows its UI, then exits. Used by CI. */
const isSmokeTest = process.argv.includes('--smoke-test');

function start(): void {
  // The keychain entry is named after this, so it must stay the same if APP_NAME changes.
  app.setName(INTERNAL_NAME);
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion() });

  // Tests point this at a temporary folder. Installed copies ignore it.
  const testFolder = isSmokeTest
    ? mkdtempSync(join(tmpdir(), 'lanpost-smoke-'))
    : app.isPackaged
      ? undefined
      : process.env['LANPOST_TEST_DATA'];
  const profile = readProfile(process.argv);
  app.setPath('userData', profileFolder(testFolder ?? app.getPath('appData'), profile));

  // Chromium would otherwise contact Google for component and field trial updates.
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');

  // The lock belongs to the data folder, so each profile can run once.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });

  registerUiScheme();
  void app.whenReady().then(() => {
    try {
      run(profile);
    } catch (error) {
      console.error(error);
      if (isSmokeTest) {
        app.exit(1);
        return;
      }
      dialog.showErrorBox(
        `${APP_NAME} could not start`,
        `${error instanceof Error ? error.message : String(error)}\n\nYour data is in:\n${app.getPath('userData')}`,
      );
      app.exit(1);
    }
  });
}

function run(profile: string): void {
  const db = openOrRecover(app.getPath('userData'));
  if (!db) {
    app.exit(0);
    return;
  }
  const services = createServices(db);
  app.on('will-quit', () => db.close());

  lockDownWebContents();
  serveUi(join(import.meta.dirname, '../renderer'));
  registerIpc(services, profile);
  installMenu((command) => sendToWindows({ type: 'menu', command }));

  nativeTheme.themeSource = services.settings.get().theme;
  services.events.subscribe((event) => {
    if (event.type === 'settings') nativeTheme.themeSource = event.settings.theme;
  });

  if (!app.isPackaged && process.platform === 'darwin') {
    app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'));
  }

  const window = createWindow(services.settings);
  if (isSmokeTest) void reportSmokeTest(window);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(services.settings);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

async function reportSmokeTest(window: BrowserWindow): Promise<void> {
  const shown = `document.querySelector('nav li')?.textContent.includes('My workspace') ?? false`;
  let passed = false;
  for (let tries = 0; tries < 60 && !passed; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    passed = await window.webContents.executeJavaScript(shown).catch(() => false);
  }
  console.log(passed ? 'Smoke test passed' : 'Smoke test failed: the UI did not load');
  app.exit(passed ? 0 : 1);
}

/** Opens the database. If it is damaged, asks what to do and never deletes the damaged file. */
function openOrRecover(folder: string): Db | undefined {
  try {
    return openDatabase(folder);
  } catch (error) {
    if (!(error instanceof DatabaseDamagedError)) throw error;
    const backup = listBackups(folder)[0];
    const buttons = ['Quit', 'Start empty', ...(backup ? ['Restore latest backup'] : [])];
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      message: `The ${APP_NAME} data file is damaged`,
      detail:
        'You can continue without it. The damaged file is kept in the data folder, so it can still be examined.\n\n' +
        folder,
      buttons,
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) return undefined;
    setDamagedDatabaseAside(folder, choice === 2 ? backup : undefined);
    return openDatabase(folder);
  }
}

try {
  start();
} catch (error) {
  dialog.showErrorBox(
    `${APP_NAME} could not start`,
    error instanceof Error ? error.message : String(error),
  );
  app.exit(1);
}
