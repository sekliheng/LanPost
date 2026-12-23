import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from '@playwright/test';

type Launch = (profile?: string) => Promise<{ app: ElectronApplication; page: Page }>;

const test = base.extend<{ launch: Launch }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires this form.
  launch: async ({}, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'lanpost-e2e-'));
    const running = new Set<ElectronApplication>();
    await use(async (profile = 'default') => {
      const app = await _electron.launch({
        args: ['.', `--profile=${profile}`],
        // By default Playwright forces the light theme, which would hide the app's own choice.
        colorScheme: null,
        env: { ...(process.env as Record<string, string>), LANPOST_TEST_DATA: folder },
      });
      running.add(app);
      app.on('close', () => running.delete(app));
      const page = await app.firstWindow();
      await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeVisible();
      return { app, page };
    });
    for (const app of running) await app.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  },
});

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' });

test('keeps workspaces, theme and window size after a restart', async ({ launch }) => {
  const first = await launch();
  await first.page.getByRole('button', { name: 'New workspace' }).click();
  await first.page.getByRole('button', { name: 'Create' }).click();
  await expect(first.page.getByRole('alert')).toHaveText('Enter a name.');
  await first.page.getByRole('textbox', { name: 'Name' }).fill('Payments');
  await first.page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(first.page.getByRole('heading', { name: 'Payments' })).toBeVisible();

  await first.page.getByRole('main').getByRole('button', { name: 'Rename' }).click();
  await first.page.getByRole('textbox', { name: 'Name' }).fill('Billing');
  await first.page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(
    sidebar(first.page).getByRole('button', { name: 'Billing', exact: true }),
  ).toBeVisible();

  await first.page.getByRole('button', { name: 'Settings' }).click();
  await first.page.getByRole('radio', { name: 'Dark' }).click();
  await expect
    .poll(() => first.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
    .toBe(true);
  await first.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setSize(1010, 640),
  );
  await first.app.close();

  const second = await launch();
  await expect(second.page.getByRole('heading', { name: 'Billing' })).toBeVisible();
  expect(await second.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(
    true,
  );
  const size = await second.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.getSize(),
  );
  expect(size).toEqual([1010, 640]);
});

test('deletes a workspace and undoes it', async ({ launch }) => {
  const { page } = await launch();
  await expect(page.getByRole('main').getByRole('button', { name: 'Delete' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Temporary');
  await page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await page.getByRole('main').getByRole('button', { name: 'Delete' }).click();
  await expect(sidebar(page).getByRole('button', { name: 'Temporary', exact: true })).toHaveCount(
    0,
  );
  // The tab next to the deleted one comes forward, and the sidebar and status bar follow it.
  const current = sidebar(page).locator('[aria-current]');
  await expect(current).toHaveText('My workspace');
  await expect(page.getByRole('contentinfo')).toContainText('My workspace');

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'Temporary' })).toBeVisible();
  await expect(current).toHaveText('Temporary');
  await page.getByRole('tab', { name: 'My workspace' }).click();
  await expect(current).toHaveText('My workspace');
});

test('keeps profiles apart, and they can run together', async ({ launch }) => {
  const a = await launch('user-a');
  const b = await launch('user-b');
  await a.page.getByRole('button', { name: 'New workspace' }).click();
  await a.page.getByRole('textbox', { name: 'Name' }).fill('Only in A');
  await a.page.getByRole('textbox', { name: 'Name' }).press('Enter');
  await expect(a.page.getByRole('heading', { name: 'Only in A' })).toBeVisible();
  await expect(b.page.getByText('Profile: user-b')).toBeVisible();
  await b.page.reload();
  await expect(sidebar(b.page).getByRole('listitem')).toHaveCount(1);
});

test('isolates the page from Node, the internet and other sites', async ({ launch }) => {
  const { app, page } = await launch();
  const exposed = await page.evaluate(() => ({
    node: ['require', 'process', 'module', 'Buffer'].filter((name) => name in window),
    api: Object.keys((window as unknown as { api: object }).api),
  }));
  expect(exposed.node).toEqual([]);
  expect(exposed.api).not.toContain('ipcRenderer');

  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents as unknown as {
      getLastWebPreferences(): Record<string, unknown>;
    };
    const { sandbox, contextIsolation, nodeIntegration } = contents.getLastWebPreferences();
    return { sandbox, contextIsolation, nodeIntegration };
  });
  expect(preferences).toEqual({ sandbox: true, contextIsolation: true, nodeIntegration: false });

  const attempts = await page.evaluate(async () => {
    const inline = document.createElement('script');
    inline.textContent = 'window.inlineRan = true';
    document.body.append(inline);
    const fetched = await fetch('https://example.com').then(
      () => true,
      () => false,
    );
    const opened = window.open('https://example.com') !== null;
    window.location.href = 'https://example.com';
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { inline: 'inlineRan' in window, fetched, opened };
  });
  expect(attempts).toEqual({ inline: false, fetched: false, opened: false });
  expect(page.url()).toMatch(/^lanpost-ui:\/\/app\//);
});

test('can reload its own page', async ({ launch }) => {
  const { page } = await launch();
  const reloaded = page.waitForEvent('load');
  await page.evaluate(() => {
    document.title = 'before';
    window.location.reload();
  });
  await reloaded;
  await expect(sidebar(page)).toBeVisible();
  await expect(page).toHaveTitle('LanPost');
});

test('works by keyboard', async ({ launch }) => {
  const { page } = await launch();
  await page.getByRole('button', { name: 'New workspace' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
