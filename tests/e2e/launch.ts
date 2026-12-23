import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

import type { PreloadApi } from '../../src/preload/api.ts';

export { expect };

type Launch = (
  profile?: string,
  name?: string,
) => Promise<{ app: ElectronApplication; page: Page }>;
type Serve = (handler: http.RequestListener) => Promise<string>;

export const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Projects' });
export const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';

const CLOSE_LIMIT_MS = 15_000;

/** Quits the app. If it hangs, says so and keeps what it was doing, instead of only timing out. */
async function close(app: ElectronApplication, resultsFolder: string): Promise<void> {
  const program = app.process();
  let isStuck = false;
  const timer = setTimeout(() => {
    isStuck = true;
    if (process.platform === 'darwin') {
      mkdirSync(resultsFolder, { recursive: true });
      const file = join(resultsFolder, `stuck-${program.pid}.txt`);
      try {
        execFileSync('sample', [String(program.pid), '1', '-file', file], { stdio: 'ignore' });
      } catch (error) {
        console.error('Could not look at the stuck app', error);
      }
    }
    program.kill('SIGKILL');
  }, CLOSE_LIMIT_MS);
  await app.close();
  clearTimeout(timer);
  expect(isStuck, 'The app did not quit by itself').toBe(false);
}

/* eslint-disable no-empty-pattern -- Playwright requires this form. */
export const test = base.extend<{ folder: string; launch: Launch; serve: Serve }>({
  folder: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'lanpost-e2e-'));
    await use(folder);
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
  launch: async ({ folder }, use, testInfo) => {
    const running = new Set<ElectronApplication>();
    const errors: string[] = [];
    await use(async (profile = 'default', name = 'Ann') => {
      const app = await _electron.launch({
        args: ['.', `--profile=${profile}`, '--use-mock-keychain'],
        // By default Playwright forces the light theme, which would hide the app's own choice.
        colorScheme: null,
        env: { ...(process.env as Record<string, string>), LANPOST_TEST_DATA: folder },
      });
      running.add(app);
      app.on('close', () => running.delete(app));
      const page = await app.firstWindow();
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (error) => errors.push(error.message));
      // Asked on the first launch only.
      const isNew = await page.evaluate(async () => {
        const answer = await (window as unknown as { api: PreloadApi }).api.getLan();
        return answer.ok && answer.data.device.name === null;
      });
      if (isNew) {
        await page.getByLabel('Your name').fill(name);
        await page.getByRole('button', { name: 'Continue' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await expect(sidebar(page)).toBeVisible();
      return { app, page };
    });
    for (const app of [...running]) await close(app, testInfo.outputDir);
    expect(errors, 'Errors in the page').toEqual([]);
  },
  /** Starts a local server and returns its address. */
  serve: async ({}, use) => {
    const servers: http.Server[] = [];
    await use(async (handler) => {
      const server = http.createServer(handler);
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
  },
});
/* eslint-enable no-empty-pattern */

/** Answers the next name dialog. */
export async function enterName(page: Page, name: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

export async function chooseFromMenu(page: Page, label: string): Promise<void> {
  await page.getByRole('menuitem', { name: label }).click();
}

/** Answers the file dialogs of the system, which tests cannot click. */
export const answerDialogs = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [file] });
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: file });
  }, path);
