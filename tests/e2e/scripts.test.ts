import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { answerDialogs, chooseFromMenu, expect, modifier, sidebar, test } from './launch.ts';
import { createProject, row, saveRequest, shareWithBob } from './two.ts';

async function write(page: Page, label: string, text: string): Promise<void> {
  const editor = page.getByRole('textbox', { name: label });
  await editor.focus();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.insertText(text);
  // Typed text gets closing brackets of its own, inserted text does not.
  await expect(page.getByRole('tab', { name: 'Scripts •' })).toBeVisible();
}
const send = (page: Page) => page.keyboard.press(`${modifier}+Enter`);
const showScript = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Script to show' }).getByRole('button', { name }).click();

test('scripts change a request, test the response and keep values', async ({ launch, serve }) => {
  const received: unknown[] = [];
  const base = await serve((request, response) => {
    received.push(request.headers['x-day']);
    response.setHeader('Content-Type', 'application/json');
    response.end('{"token":"t-123","count":2}');
  });
  const { page } = await launch();
  await createProject(page, 'Shop');
  await saveRequest(page, `${base}/list`, 'List');
  await page.getByRole('tab', { name: 'Scripts' }).click();
  await write(
    page,
    'Pre-request script',
    "console.log('starting');\npm.request.headers.upsert({ key: 'X-Day', value: 'monday' });",
  );
  await showScript(page, 'Test script');
  await write(
    page,
    'Test script',
    `pm.test('Two items', () => pm.expect(pm.response.json().count).to.eql(2));
pm.test('Three items', () => pm.expect(pm.response.json().count).to.eql(3));
pm.collectionVariables.set('lastCount', '2');`,
  );
  await send(page);
  await expect(page.getByText('200 OK')).toBeVisible();
  expect(received).toEqual(['monday']);
  await page.getByRole('tab', { name: 'Tests (1/2)' }).click();
  const results = page.getByRole('list', { name: 'Test results' });
  await expect(results.getByRole('listitem')).toHaveCount(2);
  await expect(results).toContainText('expected 2 to deeply equal 3');
  await page.keyboard.press(`${modifier}+j`);
  await expect(page.getByRole('region', { name: 'Console' })).toContainText('starting');
  await page.keyboard.press(`${modifier}+j`);

  // What a script made is shown, and can be removed.
  await row(page, 'Shop').click({ button: 'right' });
  await chooseFromMenu(page, 'Auth, scripts and variables');
  await expect(page.getByRole('table', { name: 'Set by scripts' })).toContainText('lastCount');
  await page.getByRole('button', { name: 'Remove lastCount' }).click();
  await expect(page.getByRole('table', { name: 'Set by scripts' })).toHaveCount(0);

  // The project's own script runs too, saved as it is typed.
  const project = page.getByRole('textbox', { name: 'Pre-request script' });
  await project.focus();
  await page.keyboard.insertText('const f = () => f() + 1; f();');
  await page.getByRole('tab', { name: /List/ }).click();
  await send(page);
  const failure = page.getByTestId('response').getByRole('alert');
  await expect(failure).toContainText(
    'The pre-request script of “Shop” failed, so nothing was sent.',
  );
  await expect(failure).toContainText('calls itself too many times');
  expect(received).toHaveLength(1);

  // An endless loop is stopped, and the window keeps working.
  await showScript(page, 'Pre-request');
  await page.getByRole('tab', { name: /Shop/ }).click();
  await project.focus();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.insertText('while (true) {}');
  await page.getByRole('tab', { name: /List/ }).click();
  await send(page);
  await expect(page.getByText('Waiting for the response…')).toBeVisible();
  await page.getByRole('tab', { name: 'Headers', exact: true }).click();
  await expect(failure).toContainText('nothing was sent', { timeout: 15_000 });
});

test('an imported folder runs with a CSV file after its scripts are allowed', async ({
  launch,
  serve,
  folder,
}) => {
  const received: string[] = [];
  const base = await serve((request, response) => {
    received.push(request.url ?? '');
    response.statusCode = request.url === '/pets/bad' ? 404 : 200;
    response.end('{}');
  });
  const { app, page } = await launch();
  const isOk = "pm.test('Status is 200', () => pm.response.to.have.status(200));";
  const file = join(folder, 'pets.json');
  writeFileSync(
    file,
    JSON.stringify({
      info: {
        name: 'Pets',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Animals',
          item: [
            {
              name: 'Get pet',
              request: { method: 'GET', url: `${base}/pets/{{pet}}` },
              event: [{ listen: 'test', script: { exec: [isOk] } }],
            },
            { name: 'Ping', request: { method: 'GET', url: `${base}/ping` } },
          ],
        },
      ],
    }),
  );
  await answerDialogs(app, file);
  await sidebar(page).getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Choose a file…' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: /I trust the scripts/ })).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await dialog.getByRole('button', { name: 'Open project' }).click();

  const csv = join(folder, 'pets.csv');
  writeFileSync(csv, 'pet,note\nrex,"good, boy"\nbad,\nbo,\n');
  await answerDialogs(app, csv);
  await sidebar(page).getByRole('searchbox').fill('Animals');
  await row(page, 'Animals').click({ button: 'right' });
  await chooseFromMenu(page, 'Run…');
  await page.getByRole('button', { name: 'Choose a data file…' }).click();
  await expect(page.getByRole('region', { name: 'Data file' })).toContainText('pets.csv: 3 rows');
  await expect(page.getByLabel('Iterations')).toHaveValue('3');
  await page.getByRole('button', { name: 'Run', exact: true }).click();

  await expect(dialog).toContainText('It came from an imported file.');
  expect(received).toEqual([]);
  await dialog.getByRole('button', { name: 'Allow and run' }).click();
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results).toContainText('Finished');
  await expect(results).toContainText('6 of 6 done');
  await expect(results).toContainText('2 tests passed, 1 failed');
  const once = (pet: string) => [`/pets/${pet}`, '/ping'];
  expect(received).toEqual([...once('rex'), ...once('bad'), ...once('bo')]);

  await results.getByRole('button', { name: 'Failed (1)' }).click();
  await results.getByRole('button', { name: /Get pet/ }).click();
  await expect(results).toContainText('/pets/bad');
  await expect(results.getByRole('list', { name: 'Test results' })).toContainText('Status is 200');

  const saved = join(folder, 'results.csv');
  await answerDialogs(app, saved);
  await results.getByRole('button', { name: 'Export results' }).click();
  await chooseFromMenu(page, 'As CSV…');
  await expect(page.getByText('Saved “results.csv”')).toBeVisible();
  expect(readFileSync(saved, 'utf8').trim().split('\r\n')).toHaveLength(7);

  // Stopping at the first failure leaves the rest out.
  await page.getByRole('checkbox', { name: 'Stop at the first failure' }).check();
  await page.getByRole('button', { name: 'Run again' }).click();
  await expect(results).toContainText('Stopped before the end');
  await expect(results).toContainText('3 of 6 done');
});

test('a script from another person is shown before it runs, and again when it changes', async ({
  launch,
  serve,
}) => {
  let count = 0;
  const base = await serve((_request, response) => {
    count += 1;
    response.end('ok');
  });
  const { page: a } = await launch('user-a', 'Ann');
  const { page: b } = await launch('user-b', 'Bob');
  await shareWithBob(a, b, `${base}/list`, 'viewer');
  await a.getByRole('tab', { name: 'Scripts' }).click();
  await write(a, 'Pre-request script', "console.log('first');");
  await a.keyboard.press(`${modifier}+s`);

  await expect(b.getByRole('tab', { name: 'Scripts •' })).toBeVisible();
  await send(b);
  const dialog = b.getByRole('dialog');
  await expect(dialog).toContainText('Ann wrote it.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(count).toBe(0);
  await send(b);
  await dialog.getByRole('button', { name: 'Allow and run' }).click();
  await expect(b.getByText('200 OK')).toBeVisible();

  // Ann is not asked about her own script.
  await send(a);
  await expect(a.getByText('200 OK')).toBeVisible();
  expect(count).toBe(2);

  await write(a, 'Pre-request script', "console.log('second');");
  await a.keyboard.press(`${modifier}+s`);
  await b.getByRole('tab', { name: 'Scripts •' }).click();
  await expect(b.getByTestId('request').getByRole('code')).toContainText('second');
  await send(b);
  await expect(dialog).toContainText('Ann changed it since it last ran here.');
  await expect(dialog).toContainText('first');
  await expect(dialog).toContainText('second');
  await dialog.getByRole('button', { name: 'Allow and run' }).click();
  await expect.poll(() => count).toBe(3);
});
