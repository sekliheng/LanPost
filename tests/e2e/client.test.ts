import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { chooseFromMenu, enterName, expect, modifier, sidebar, test } from './launch.ts';

const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true }).click();
const responseBody = (page: Page) => page.locator('#response .monaco-editor .view-lines');

/** A tree item by its name, which follows the method or status. */
const itemIn = (page: Page, name: string) =>
  sidebar(page).getByRole('treeitem', { name: new RegExp(`^([A-Z0-9]+ )?${name}$`) });

async function menuFor(page: Page, name: string, entry: string): Promise<void> {
  await itemIn(page, name).getByText(name, { exact: true }).click({ button: 'right' });
  await chooseFromMenu(page, entry);
}

async function drag(page: Page, from: string, to: string): Promise<void> {
  const center = async (name: string) => {
    const box = await itemIn(page, name).boundingBox();
    if (!box) throw new Error(`${name} is not visible`);
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
  };
  await page.mouse.move(...(await center(from)));
  await page.mouse.down();
  await page.mouse.move(...(await center(to)), { steps: 10 });
  await page.mouse.up();
}

async function newTab(page: Page, address: string): Promise<void> {
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(address);
}

/** Answers the file dialogs, which tests cannot click. */
const answerDialogs = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, filePath) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, path);

test('creates, sends and saves a request, and keeps drafts after a restart', async ({
  launch,
  serve,
}) => {
  const address = await serve((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.setHeader('set-cookie', 'session=abc; HttpOnly');
    response.end(JSON.stringify({ method: request.method, path: request.url }));
  });
  const first = await launch();
  const { page } = first;
  await page.getByRole('button', { name: 'Create a project' }).click();
  await enterName(page, 'Shop');
  await menuFor(page, 'Shop', 'New folder…');
  await enterName(page, 'Users');
  await menuFor(page, 'Users', 'New request');

  // The URL and the tables follow each other.
  await url(page).fill(`${address}/users/:id?page=2`);
  await expect(page.getByRole('combobox', { name: 'param 1 name' })).toHaveValue('page');
  await page.getByRole('combobox', { name: 'Value of id' }).fill('42');
  await page.getByRole('combobox', { name: 'New param name' }).fill('sort');
  await page.getByRole('combobox', { name: 'param 2 value' }).fill('name');
  await expect(url(page)).toHaveValue(`${address}/users/:id?page=2&sort=name`);
  await page.getByRole('checkbox', { name: 'Use param 1' }).uncheck();
  await expect(url(page)).toHaveValue(`${address}/users/:id?sort=name`);

  await send(page);
  await expect(page.getByLabel('Status')).toHaveText('200 OK');
  await expect(responseBody(page)).toContainText('"path": "/users/42?sort=name"');
  await page.getByRole('tab', { name: 'Cookies (1)' }).click();
  await expect(page.getByRole('table', { name: 'Response cookies' })).toContainText('HttpOnly');

  await expect(page.getByRole('tab', { name: /New request.*not saved/ })).toBeVisible();
  await page.keyboard.press(`${modifier}+s`);
  await expect(page.getByRole('tab', { name: /not saved/ })).toHaveCount(0);

  await url(page).fill(`${address}/draft`);
  await newTab(page, `${address}/never-saved`);
  await page.waitForTimeout(500);
  await first.app.close();

  const second = await launch();
  await expect(url(second.page)).toHaveValue(`${address}/never-saved`);
  await second.page.getByRole('tab', { name: /New request.*not saved/ }).click();
  await expect(url(second.page)).toHaveValue(`${address}/draft`);
});

test('keeps edits made just before quitting', async ({ launch }) => {
  const first = await launch();
  await newTab(first.page, 'localhost/last-words');
  await first.app.close();
  const second = await launch();
  await expect(url(second.page)).toHaveValue('localhost/last-words');
});

test('organizes the tree: move, duplicate, search, delete and undo', async ({ launch }) => {
  const { page } = await launch();
  await page.getByRole('button', { name: 'Create a project' }).click();
  await enterName(page, 'Shop');
  for (const name of ['Alpha', 'Beta']) {
    await menuFor(page, 'Shop', 'New folder…');
    await enterName(page, name);
  }
  await drag(page, 'Beta', 'Alpha');
  await expect(itemIn(page, 'Beta')).toHaveAttribute('aria-level', '3');

  // The same by keyboard: rename, open the menu, change the order.
  await itemIn(page, 'Beta').click();
  await page.keyboard.press('F2');
  await enterName(page, 'Gamma');
  await itemIn(page, 'Gamma').click();
  await page.keyboard.press('Shift+F10');
  await chooseFromMenu(page, 'Duplicate');
  await expect(itemIn(page, 'Gamma copy')).toBeVisible();
  await itemIn(page, 'Gamma copy').click();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(sidebar(page).getByRole('treeitem')).toHaveText([
    'Shop',
    'Alpha',
    'Gamma copy',
    'Gamma',
  ]);

  await menuFor(page, 'Alpha', 'Duplicate');
  await expect(itemIn(page, 'Alpha copy')).toBeVisible();
  await menuFor(page, 'Alpha copy', 'Delete');
  await expect(itemIn(page, 'Alpha copy')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(itemIn(page, 'Alpha copy')).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search projects' }).fill('copy');
  await expect(sidebar(page).getByRole('treeitem')).toHaveText([
    'Shop',
    'Alpha',
    'Gamma copy',
    'Alpha copy',
    'Gamma copy',
  ]);
});

test('sends files, and shows the console and history', async ({ launch, serve, folder }) => {
  let received = '';
  const address = await serve((request, response) => {
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (received += chunk));
    request.on('end', () => response.writeHead(201).end());
  });
  const { app, page } = await launch();
  const file = join(folder, 'notes.txt');
  writeFileSync(file, 'file content here');
  await answerDialogs(app, file);

  await newTab(page, `${address}/upload`);
  await page.getByRole('combobox', { name: 'Method' }).click();
  await page.getByRole('option', { name: 'POST' }).click();
  await page.getByRole('tab', { name: 'Body' }).click();
  await page.getByRole('radio', { name: 'Form data' }).click();
  await page.getByRole('combobox', { name: 'New field name' }).fill('notes');
  await page.getByRole('button', { name: 'Use a file instead' }).first().click();
  await page.getByRole('button', { name: 'Choose a file for field 1' }).click();
  await expect(page.getByText('notes.txt')).toBeVisible();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.getByLabel('Status')).toHaveText('201 Created');
  expect(received).toContain('file content here');
  expect(received).toContain('filename="notes.txt"');

  await page.keyboard.press(`${modifier}+j`);
  const consolePanel = page.getByRole('region', { name: 'Console' });
  await consolePanel.getByRole('button', { name: /POST/ }).click();
  await expect(consolePanel).toContainText('multipart/form-data');

  await page.getByRole('button', { name: 'History' }).click();
  const history = page.getByRole('navigation', { name: 'History' });
  await expect(history.getByRole('region', { name: 'Today' })).toContainText('/upload');
  await history.getByRole('button', { name: /^POST/ }).click();
  await expect(page.getByRole('main').getByRole('tab', { name: /POST/ })).toHaveCount(2);
  await history.getByRole('button', { name: 'Clear' }).click();
  await page.getByRole('button', { name: 'Clear history' }).click();
  await expect(history).toContainText('Requests you send appear here.');
});

test('handles a very large response, saves it, and cancels a slow one', async ({
  launch,
  serve,
  folder,
}) => {
  const chunk = Buffer.alloc(1024 * 1024, 'line of text\n');
  const address = await serve((request, response) => {
    if (request.url === '/slow') return;
    let left = 100;
    const write = (): void => {
      while (left-- > 0) if (!response.write(chunk)) return void response.once('drain', write);
      response.end();
    };
    response.setHeader('content-type', 'text/plain');
    write();
  });
  const { app, page } = await launch();
  await newTab(page, address);
  // Counts the longest time the page could not react.
  await page.evaluate(() => {
    const state = window as unknown as { longest: number };
    state.longest = 0;
    let last = performance.now();
    setInterval(() => {
      state.longest = Math.max(state.longest, performance.now() - last);
      last = performance.now();
    }, 10);
  });
  await send(page);
  await expect(page.getByText(/Showing the first .* of 105 MB/)).toBeVisible({ timeout: 30_000 });
  expect(
    await page.evaluate(() => (window as unknown as { longest: number }).longest),
  ).toBeLessThan(1000);
  const saved = join(folder, 'saved.txt');
  await answerDialogs(app, saved);
  await page.getByRole('button', { name: 'Save all to file' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved “' })).toBeVisible();
  expect(readFileSync(saved).length).toBe(100 * chunk.length);

  await url(page).fill(`${address}/slow`);
  await send(page);
  await page.getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.locator('#response')).toContainText(/cancelled/i);
});

test('explains failures, and previews HTML without running or loading anything', async ({
  launch,
  serve,
}) => {
  const requested: string[] = [];
  const address = await serve((request, response) => {
    requested.push(request.url ?? '');
    response.setHeader('content-type', 'text/html');
    response.end(`<h1>Hello</h1><img src="${address}/pixel.png">
      <script>document.querySelector('h1').textContent = 'Ran'</script>
      <meta http-equiv="refresh" content="0;url=${address}/moved">`);
  });
  const { page } = await launch();
  await newTab(page, 'http://127.0.0.1:1/');
  await send(page);
  await expect(page.getByRole('alert')).toContainText('What to try');

  await url(page).fill(address);
  await send(page);
  await page.getByRole('button', { name: 'Preview' }).click();
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading')).toHaveText('Hello');
  await page.waitForTimeout(500);
  await expect(frame.getByRole('heading')).toHaveText('Hello');
  expect(requested).toEqual(['/']);
});

test('saves a response as an example and shows it again', async ({ launch, serve }) => {
  const address = await serve((_request, response) => response.end('{"saved":true}'));
  const { page } = await launch();
  await newTab(page, address);
  await page.keyboard.press(`${modifier}+s`);
  await enterName(page, 'Ping');
  await send(page);
  await page.getByRole('button', { name: 'Save response' }).click();
  await chooseFromMenu(page, 'Save as example…');
  await enterName(page, 'Works');
  await itemIn(page, 'Ping').click();
  await page.keyboard.press('ArrowRight');
  await itemIn(page, 'Works').click();
  await expect(page.getByRole('heading', { name: 'Works' })).toBeVisible();
  await expect(page.locator('.monaco-editor .view-lines').last()).toContainText('"saved": true');
});

test('shows an image', async ({ launch, serve }) => {
  const icon = readFileSync('build/icon.png');
  const address = await serve((_request, response) => {
    response.setHeader('content-type', 'image/png');
    response.end(icon);
  });
  const { page } = await launch();
  await newTab(page, address);
  await send(page);
  await expect(page.locator('#response')).toContainText(/image\/png \d+ × \d+/);
});
