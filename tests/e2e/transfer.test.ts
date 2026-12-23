import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { chooseFromMenu, expect, modifier, sidebar, test } from './launch.ts';
import { createProject, row, url } from './two.ts';

/** Answers the file dialogs of the system, which tests cannot click. */
const answerDialogs = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [file] });
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: file });
  }, path);

const collection = (base: string) => ({
  info: {
    name: 'Pets',
    description: 'All about **pets**',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: 'file-token-1' }] },
  variable: [{ key: 'base', value: base }],
  item: [
    {
      name: 'Dogs',
      item: [
        {
          name: 'List dogs',
          request: { method: 'GET', url: '{{base}}/dogs?size=5' },
          event: [{ listen: 'test', script: { exec: ['pm.test("a")'] } }],
          response: [{ name: 'Two dogs', code: 200, status: 'OK', body: '["Rex","Bo"]' }],
        },
      ],
    },
  ],
});

test('a Postman collection imports, sends, exports and restores', async ({
  launch,
  serve,
  folder,
}) => {
  const received: string[] = [];
  const base = await serve((request, response) => {
    received.push(`${request.url} ${request.headers.authorization}`);
    response.end('woof');
  });
  const { app, page } = await launch();
  const file = join(folder, 'pets.json');
  writeFileSync(file, JSON.stringify(collection(base)));
  await answerDialogs(app, file);

  await sidebar(page).getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('1 folder, 1 request, 1 example, 1 variable');
  await expect(dialog).toContainText('do not run until scripts are supported');
  await expect(row(page, 'Pets')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByRole('button', { name: 'Open project' }).click();
  await expect(page.locator('.markdown strong')).toHaveText('pets');

  await sidebar(page).getByRole('searchbox').fill('list dogs');
  await row(page, 'List dogs').click();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.getByText('200 OK')).toBeVisible();
  expect(received).toEqual(['/dogs?size=5 Bearer file-token-1']);
  await sidebar(page).getByRole('searchbox').fill('');

  // The docs show the example, and links in them work.
  await row(page, 'Pets').click({ button: 'right' });
  await chooseFromMenu(page, 'API docs');
  const docs = page.frameLocator('iframe[title="API docs of Pets"]');
  await expect(docs.getByRole('heading', { name: 'List dogs' })).toBeVisible();
  await docs.getByText('Example: Two dogs (200 OK)').click();
  await expect(docs.getByText('["Rex","Bo"]')).toBeVisible();
  await docs.getByRole('link', { name: 'GET List dogs' }).click();
  await expect(docs.getByRole('heading', { name: 'List dogs' })).toBeInViewport();

  const backup = join(folder, 'pets.backup.json');
  await answerDialogs(app, backup);
  await row(page, 'Pets').click({ button: 'right' });
  await chooseFromMenu(page, 'Export…');
  await dialog.getByRole('button', { name: 'Export…' }).click();
  await expect(dialog).toContainText('Saved as “pets.backup.json”');
  await dialog.getByRole('button', { name: 'Done' }).click();
  expect(readFileSync(backup, 'utf8')).toContain('pm.test');
  expect(readFileSync(backup, 'utf8')).not.toContain('file-token-1');

  await page.keyboard.press(`${modifier}+k`);
  await page.getByPlaceholder('Search requests, documents').fill('import a file');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(dialog).toContainText('Enter passwords and tokens again');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(row(page, 'Pets')).toHaveCount(2);
});

test('environments go in a project, and a bad file is explained', async ({ launch, folder }) => {
  const { app, page } = await launch();
  await createProject(page, 'Shop');
  const file = join(folder, 'environment.yaml');
  writeFileSync(file, 'a: [1');
  await answerDialogs(app, file);
  await sidebar(page).getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByRole('alert')).toContainText('Line 1');

  writeFileSync(file, '{"name":"Live","values":[{"key":"token","value":"v","type":"secret"}]}');
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  await expect(page.getByLabel('Add this environment to')).toHaveValue(/.+/);
  await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Open environment' }).click();
  await expect(page.getByLabel('variable 1 name')).toHaveValue('token');
});

test('a cURL command becomes a request, and a request becomes code', async ({ launch, serve }) => {
  const received: string[] = [];
  const base = await serve((request, response) => {
    received.push(`${request.method} ${request.url} ${request.headers.authorization}`);
    response.end('ok');
  });
  const { page } = await launch();
  const command = `curl -X PUT '${base}/a?b=1' -H 'Authorization: Bearer curl-token-2' -d '{"x":1}' --http9`;
  await page.keyboard.press(`${modifier}+t`);
  await url(page).focus();
  await url(page).evaluate((input, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text', text);
    input.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    );
  }, command);
  await expect(url(page)).toHaveValue(`${base}/a?b=1`);
  await expect(page.getByText('The option --http9.')).toBeVisible();
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(page.getByText('200 OK')).toBeVisible();
  expect(received).toEqual(['PUT /a?b=1 Bearer curl-token-2']);

  await page.getByRole('button', { name: 'Show as code' }).click();
  const code = page.getByRole('dialog').locator('.view-lines');
  await expect(code).toContainText('Bearer {{token}}');
  await page.getByLabel('Language').selectOption('python');
  await expect(code).toContainText('import requests');
  await page.getByLabel('Include secrets').check();
  await expect(code).toContainText('Bearer curl-token-2');
});

test('a very large collection imports while the window stays usable', async ({
  launch,
  folder,
}) => {
  const { app, page } = await launch();
  const body = { mode: 'raw', raw: 'x'.repeat(2_000) };
  const item = Array.from({ length: 5_000 }, (_, index) => ({
    name: `Request ${index}`,
    request: { method: 'POST', url: 'http://localhost/a', body },
  }));
  const file = join(folder, 'large.json');
  writeFileSync(file, JSON.stringify({ ...collection('http://localhost'), item }));
  await answerDialogs(app, file);
  await sidebar(page).getByRole('button', { name: 'Import', exact: true }).click();

  // The longest time in which the window could not react.
  await page.evaluate(() => {
    const state = window as unknown as { longest: number };
    state.longest = 0;
    let last = performance.now();
    setInterval(() => {
      state.longest = Math.max(state.longest, performance.now() - last);
      last = performance.now();
    }, 20);
  });
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('5000 requests');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog).toContainText('Import finished', { timeout: 20_000 });
  const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest);
  console.log(`Longest pause: ${Math.round(longest)} ms`);
  expect(longest).toBeLessThan(2_000);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await sidebar(page).getByRole('searchbox').fill('Request 4999');
  await expect(row(page, 'Request 4999')).toBeVisible();
});
