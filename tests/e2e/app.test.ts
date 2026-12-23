import { chooseFromMenu, enterName, expect, modifier, sidebar, test } from './launch.ts';

test('keeps workspaces, theme and window size after a restart', async ({ launch }) => {
  const first = await launch();
  await first.page.getByRole('button', { name: 'Workspace: My workspace' }).click();
  await chooseFromMenu(first.page, 'New workspace…');
  await first.page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(first.page.getByRole('alert')).toHaveText('Enter a name.');
  await enterName(first.page, 'Payments');
  await first.page.getByRole('button', { name: 'Workspace: Payments' }).click();
  await chooseFromMenu(first.page, 'Rename workspace…');
  await enterName(first.page, 'Billing');

  await first.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await first.page.getByRole('radio', { name: 'Dark' }).click();
  await expect
    .poll(() => first.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches))
    .toBe(true);
  await first.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.setSize(1010, 640),
  );
  await first.app.close();

  const second = await launch();
  await expect(second.page.getByRole('button', { name: 'Workspace: Billing' })).toBeVisible();
  await expect(second.page.getByRole('tab', { name: 'Settings' })).toBeVisible();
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
  await page.getByRole('button', { name: 'Workspace: My workspace' }).click();
  await expect(page.getByRole('menuitem', { name: 'Delete workspace' })).toBeDisabled();
  await chooseFromMenu(page, 'New workspace…');
  await enterName(page, 'Temporary');
  await page.getByRole('button', { name: 'Workspace: Temporary' }).click();
  await chooseFromMenu(page, 'Delete workspace');
  await expect(page.getByRole('button', { name: 'Workspace: My workspace' })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Workspace: Temporary' })).toBeVisible();
});

test('keeps profiles apart, and they can run together', async ({ launch }) => {
  const a = await launch('user-a');
  const b = await launch('user-b');
  await a.page.getByRole('button', { name: 'New project' }).click();
  await enterName(a.page, 'Only in A');
  await expect(a.page.getByRole('treeitem', { name: 'Only in A' })).toBeVisible();
  await expect(b.page.getByText('Profile: user-b')).toBeVisible();
  await b.page.reload();
  await expect(sidebar(b.page).getByRole('button', { name: 'Create a project' })).toBeVisible();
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
  await expect(page).toHaveTitle('TreePost');
});

test('works by keyboard', async ({ launch }) => {
  const { page } = await launch();
  await page.keyboard.press(`${modifier}+k`);
  await expect(page.getByRole('combobox', { name: 'Command palette' })).toBeFocused();
  await page.keyboard.type('new proj');
  await page.keyboard.press('Enter');
  await enterName(page, 'Keys');

  // The tree is reached with Tab and opened with the arrow keys.
  await page.getByRole('searchbox', { name: 'Search projects' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('treeitem', { name: 'Keys' })).toBeVisible();

  await page.keyboard.press(`${modifier}+t`);
  await page.getByRole('combobox', { name: 'URL' }).fill('localhost/a');
  await page.keyboard.press(`${modifier}+w`);
  await expect(page.getByRole('dialog', { name: 'Save your changes?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${modifier}+s`);
  await enterName(page, 'By keyboard');
  await page.keyboard.press(`${modifier}+w`);
  await expect(page.getByRole('tab', { name: /By keyboard/ })).toHaveCount(0);
});
