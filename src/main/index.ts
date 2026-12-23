import { mkdtempSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, nativeTheme, powerMonitor, session, shell } from 'electron';
import { APP_NAME, DEVELOPMENT_NAME, INTERNAL_NAME } from '../shared/app.ts';
import {
  DatabaseDamagedError,
  listBackups,
  openDatabase,
  setDamagedDatabaseAside,
  type Db,
} from './db/database.ts';
import { systemEncryptor } from './encryptor.ts';
import { BodyStore } from './http/bodyStore.ts';
import { createNetwork } from './http/network.ts';
import { OAuthService } from './http/oauth.ts';
import { RunnerService } from './http/runner.ts';
import { ConnectionManager } from './realtime/manager.ts';
import { tryConnection } from './realtime/smokeTest.ts';
import { HttpService } from './http/service.ts';
import { registerIpc, sendToWindows } from './ipc/register.ts';
import { checkWindowsFirewall } from './lan/firewall.ts';
import { startBonjour } from './lan/discovery.ts';
import { LanService } from './lan/service.ts';
import { WorkerSession } from './scripts/session.ts';
import { installMenu } from './menu.ts';
import { profileFolder, readProfile } from './profile.ts';
import { lockDownWebContents, registerUiScheme, serveUi } from './security.ts';
import { createServices } from './services/index.ts';
import { checkForUpdates } from './updates.ts';
import { createWindow } from './window.ts';

/** Checks that a packaged build opens its database and shows its UI, then exits. Used by CI. */
const isSmokeTest = process.argv.includes('--smoke-test');

function start(): void {
  // The keychain entry is named after this, so it must stay the same if APP_NAME changes.
  const name = app.isPackaged ? INTERNAL_NAME : DEVELOPMENT_NAME;
  app.setName(name);
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion() });

  // Tests point this at a temporary folder. Installed copies ignore it.
  const testFolder = isSmokeTest
    ? mkdtempSync(join(tmpdir(), 'lanpost-smoke-'))
    : app.isPackaged
      ? undefined
      : process.env['LANPOST_TEST_DATA'];
  // Test windows must not take the keyboard from whoever is using this computer.
  const isInBackground = testFolder !== undefined;
  if (isInBackground && process.platform === 'darwin') app.setActivationPolicy('accessory');
  const profile = readProfile(process.argv);
  app.setPath('userData', profileFolder(testFolder ?? app.getPath('appData'), name, profile));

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
      run(profile, isInBackground);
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

function run(profile: string, isInBackground: boolean): void {
  const db = openOrRecover(app.getPath('userData'));
  if (!db) {
    app.exit(0);
    return;
  }
  const services = createServices(db, systemEncryptor);
  const bodies = new BodyStore(join(app.getPath('userData'), 'temporary'));
  const network = createNetwork(
    services.settings,
    services.localValues,
    (url) => session.defaultSession.resolveProxy(url),
    `${APP_NAME}/${app.getVersion()}`,
  );
  const openBrowser = (url: string) => shell.openExternal(url);
  const oauth = new OAuthService({ services, network, bodies, openBrowser });
  const newSession = () => new WorkerSession();
  const tools = { services, network, bodies, oauth, newSession };
  const http = new HttpService(tools);
  const runner = new RunnerService(tools);
  const connections = new ConnectionManager(tools);
  // Tests stay on this computer. In development, two profiles on it can find each other.
  const loopback = '127.0.0.1';
  const lan = new LanService(services, {
    bindAddress: isInBackground ? loopback : '0.0.0.0',
    addresses: () => (isInBackground ? [loopback] : localAddresses()),
    ...(!isInBackground &&
      process.platform === 'win32' && {
        checkFirewall: () => checkWindowsFirewall(process.execPath),
      }),
    startDiscovery: startBonjour(() => [
      ...(isInBackground ? [] : localAddresses()),
      ...(app.isPackaged ? [] : [loopback]),
    ]),
  });
  powerMonitor.on('resume', () => lan.wake());
  // Says goodbye to others and to servers, but does not keep the app from closing for long.
  let isLeaving = false;
  app.on('will-quit', (event) => {
    event.preventDefault();
    if (isLeaving) return;
    isLeaving = true;
    const limit = new Promise((resolve) => setTimeout(resolve, 2_000));
    void Promise.race([Promise.all([lan.stop(), connections.stopAll()]), limit]).finally(() => {
      bodies.clear();
      db.close();
      app.exit();
    });
  });

  lockDownWebContents();
  serveUi(join(import.meta.dirname, '../renderer'));
  // Tests never ask GitHub.
  const address = isInBackground
    ? (process.env['LANPOST_TEST_RELEASE'] ?? `http://${loopback}:1/`)
    : undefined;
  const current = app.getVersion();
  registerIpc({
    ...{ services, http, runner, connections, oauth, bodies, profile, lan, openBrowser },
    findUpdate: () =>
      checkForUpdates({ network, bodies, current, ...(address !== undefined && { address }) }),
  });
  void lan.start();
  installMenu((command) => sendToWindows({ type: 'command', command }));

  nativeTheme.themeSource = services.settings.get().theme;
  services.events.subscribe((event) => {
    if (event.type === 'settings') nativeTheme.themeSource = event.settings.theme;
  });

  if (!app.isPackaged && process.platform === 'darwin') {
    app.dock?.setIcon(join(app.getAppPath(), 'build/icon.png'));
  }

  const window = createWindow(services.settings, isInBackground);
  if (isSmokeTest) void reportSmokeTest(window, { services, connections });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(services.settings, isInBackground);
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

/** This computer's IPv4 addresses on every network it is connected to. */
const localAddresses = (): string[] =>
  Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter(({ family, internal, address }) => {
      // Without a network, systems make up an address that others cannot reach.
      return family === 'IPv4' && !internal && !address.startsWith('169.254.');
    })
    .map(({ address }) => address);

async function reportSmokeTest(
  window: BrowserWindow,
  tools: Parameters<typeof tryConnection>[1],
): Promise<void> {
  const shown = `document.body.innerText.includes('My workspace') ?? false`;
  let passed = false;
  for (let tries = 0; tries < 240 && !passed; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    passed = await window.webContents.executeJavaScript(shown).catch(() => false);
  }
  if (!passed) console.log('Smoke test failed: the UI did not load');
  else if (!(await canRunScripts())) {
    passed = false;
    console.log('Smoke test failed: a script did not run');
  } else passed = await canConnect(tools);
  if (passed) console.log('Smoke test passed');
  app.exit(passed ? 0 : 1);
}

/** Talks to the test servers that are named with `--try=`. */
async function canConnect(tools: Parameters<typeof tryConnection>[1]): Promise<boolean> {
  const targets = process.argv.flatMap((arg) => (arg.startsWith('--try=') ? [arg.slice(6)] : []));
  for (const target of targets) {
    try {
      await tryConnection(target, tools);
      console.log(`Connected to ${target}`);
    } catch (error) {
      console.log(`Smoke test failed: ${target}: ${(error as Error).message}`);
      return false;
    }
  }
  return true;
}

/** Scripts run in a worker with WebAssembly, which packaging or signing could break. */
async function canRunScripts(): Promise<boolean> {
  const session = new WorkerSession();
  const none = { local: [], data: [], environment: null, project: null, global: [] };
  const output = await session.run(
    {
      ...{ kind: 'preRequest', source: "console.log('ran')", response: null },
      info: { requestName: '', requestId: null, iteration: 0, iterationCount: 1 },
      ...{ environmentName: null, variables: none },
      request: { method: 'GET', url: '', headers: [], body: { mode: 'none' } },
    },
    new AbortController().signal,
  );
  session.close();
  return output.logs[0]?.text === 'ran';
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
