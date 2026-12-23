import type { Page } from '@playwright/test';
import { chooseFromMenu, enterName, expect, modifier, test } from './launch.ts';
import { row, shareProject, shareWithBob, url } from './two.ts';

const save = (page: Page) => page.keyboard.press(`${modifier}+s`);
const choose = async (page: Page, item: string, entry: string) => {
  await row(page, item).first().click({ button: 'right' });
  await chooseFromMenu(page, entry);
};
const editor = (page: Page) => page.getByRole('textbox', { name: 'Document text, in Markdown' });
const write = async (page: Page, text: string) => {
  await editor(page).focus();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.insertText(text);
};
const written = (page: Page) => page.locator('main .view-lines');

test('an editor changes a project, and both settle a conflict', async ({ launch }) => {
  const [{ page: a }, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await shareWithBob(a, b, 'http://localhost/one', 'editor');

  // Bob types, which Ann can see, and saves, which reaches her within a second.
  await url(b).fill('http://localhost/bob');
  await expect(a.getByText('Bob is editing this.')).toBeVisible();
  await expect(a.getByRole('button', { name: 'Bob is editing “List”' })).toBeVisible();
  await save(b);
  await expect(url(a)).toHaveValue('http://localhost/bob', { timeout: 1_000 });
  await expect(a.getByText('Bob is editing this.')).toHaveCount(0);

  // Both change the URL. Ann also changes the method, which is no conflict.
  await url(b).fill('http://localhost/bob-2');
  await url(a).fill('http://localhost/ann');
  await a.getByRole('combobox', { name: 'Method' }).fill('POST');
  await save(a);
  await expect(b.getByText(/^Ann changed what you are changing here/)).toBeVisible();
  await expect(b.getByRole('combobox', { name: 'Method' })).toHaveValue('POST');
  await expect(url(b)).toHaveValue('http://localhost/bob-2');

  await save(b);
  const dialog = b.getByRole('dialog', { name: 'You and Ann changed “List”' });
  await expect(dialog.getByLabel(/, Your version$/)).toHaveText('http://localhost/bob-2');
  await expect(dialog.getByLabel(/, Ann’s version$/)).toHaveText('http://localhost/ann');
  await dialog.getByRole('button', { name: 'Decide later' }).click();
  await expect(url(b)).toHaveValue('http://localhost/bob-2');
  await expect(url(a)).toHaveValue('http://localhost/ann');

  await save(b);
  await dialog.getByRole('button', { name: 'Keep mine' }).click();
  await expect(url(a)).toHaveValue('http://localhost/bob-2');
  await expect(b.getByRole('tab', { name: /List/ })).not.toHaveAccessibleName(/not saved/);

  // The other two answers: a copy keeps both, and theirs drops ours.
  await url(b).fill('http://localhost/bob-3');
  await url(a).fill('http://localhost/ann-3');
  await save(a);
  await b.getByRole('button', { name: 'Compare…' }).click();
  await dialog.getByRole('button', { name: 'Save mine as copy' }).click();
  await b.getByLabel('Save in').selectOption({ label: 'Shop' });
  await enterName(b, 'List of Bob');
  await expect(url(b)).toHaveValue('http://localhost/bob-3');
  await expect(row(a, 'List of Bob')).toBeVisible();
  await b.getByRole('treeitem', { name: 'List', exact: false }).first().click();
  await url(b).fill('http://localhost/bob-4');
  await url(a).fill('http://localhost/ann-4');
  await save(a);
  await b.getByRole('button', { name: 'Compare…' }).click();
  await dialog.getByRole('button', { name: 'Keep theirs' }).click();
  await expect(url(b)).toHaveValue('http://localhost/ann-4');

  // Ann sees who did what.
  await choose(a, 'Shop', 'Activity');
  const today = a.getByRole('region', { name: 'Today' });
  await expect(today).toContainText('Bob changed URL and parameters of the request List');
  await expect(today).toContainText('Bob created the request List of Bob');
});

test('two people type in the same variable, and one decides', async ({ launch }) => {
  const [{ page: a }, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await shareWithBob(a, b, 'http://localhost/one', 'editor');
  await choose(a, 'Shop', 'Auth, scripts and variables');
  await a.getByLabel('New variable name').fill('base');
  await a.getByLabel('New variable value').fill('start');
  await a.keyboard.press('Enter');
  await choose(b, 'Shop', 'Auth, scripts and variables');
  const value = (page: Page) => page.getByLabel('variable 1 shared value');
  await expect(value(b)).toHaveValue('start');

  // Bob has started to type when the change of Ann arrives.
  await value(b).fill('of-bob');
  await value(a).fill('of-ann');
  await value(a).blur();
  const isAsked = (page: Page) => page.getByRole('dialog').getByText('of-bob', { exact: true });
  await expect(isAsked(b)).toBeVisible();
  await b.keyboard.press('Escape');
  await expect(isAsked(b)).toBeVisible();
  await b.getByRole('button', { name: 'Save mine as copy' }).click();
  await expect(a.getByLabel('variable 2 name')).toHaveValue('base_copy');
  await expect(a.getByLabel('variable 2 shared value')).toHaveValue('of-bob');
  await expect(value(b)).toHaveValue('of-ann');
});

test('taking away the right to edit works at once and keeps what was typed', async ({ launch }) => {
  const [{ page: a }, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await shareWithBob(a, b, 'http://localhost/one', 'editor');
  await url(b).fill('http://localhost/bob');

  await choose(a, 'Shop', 'Sharing…');
  await a.getByLabel('Role of Bob').selectOption('viewer');
  await expect(b.getByRole('button', { name: 'Save a copy…' }).first()).toBeVisible();
  await expect(url(b)).toHaveValue('http://localhost/bob');

  await a.getByRole('button', { name: 'Remove Bob' }).click();
  await expect(b.getByText(/^This was deleted, or is no longer shared with you/)).toBeVisible();
  await expect(url(b)).toHaveValue('http://localhost/bob');
  await save(b);
  await enterName(b, 'Rescued');
  await expect(url(b)).toHaveValue('http://localhost/bob');
  await expect(row(b, 'My project')).toBeVisible();
});

test('keeps a read-only copy while the owner is offline', async ({ launch }) => {
  const [first, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await shareWithBob(first.page, b, 'http://localhost/one', 'editor');
  await url(b).fill('http://localhost/bob');
  await first.app.close();

  await expect(b.getByText(/^Shared by Ann, who is offline\./)).toBeVisible();
  await expect(row(b, 'Shop')).toHaveAccessibleName(/offline/);
  await row(b, 'Shop').click({ button: 'right' });
  await expect(b.getByRole('menuitem', { name: 'Rename…' })).toHaveCount(0);
  await chooseFromMenu(b, 'Duplicate to my projects');
  await expect(row(b, 'Shop copy')).toBeVisible();

  // Ann comes back, and Bob can save what he typed before she left.
  const { page: a } = await launch('a', 'Ann');
  await expect(b.getByText(/What you save changes it for everyone/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(url(b)).toHaveValue('http://localhost/bob');
  await save(b);
  await a.getByRole('tab', { name: /List/ }).click();
  await expect(url(a)).toHaveValue('http://localhost/bob');
});

test('documents are shared on their own, and show nothing unsafe', async ({ launch, serve }) => {
  let hits = 0;
  const server = await serve((_request, response) => {
    hits += 1;
    response.end();
  });
  const [{ page: a }, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await shareWithBob(a, b, 'http://localhost/one', 'viewer');
  await b.getByRole('tab', { name: 'Network' }).click();

  await choose(a, 'Shop', 'New document…');
  await enterName(a, 'Guide');
  await write(
    a,
    [
      '# Welcome',
      `![pixel](${server}/pixel.png)`,
      '<img src=x onerror="document.title=1"><script>document.title=2</script>',
      '[bad](javascript:alert(1)) [web](https://example.test/page)',
      '',
    ].join('\n\n'),
  );
  await a.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await a.getByRole('button', { name: 'Link to request' }).click();
  await a.getByPlaceholder('Search requests in this project').press('Enter');
  await expect(written(a)).toContainText('[List](request:');
  await save(a);

  await row(b, 'Guide').click();
  const preview = b.getByRole('region', { name: 'Preview' });
  await expect(preview.getByRole('heading', { name: 'Welcome' })).toBeVisible();
  await expect(preview.getByText('Image not loaded: pixel')).toBeVisible();
  await expect(preview.locator('img, script, iframe')).toHaveCount(0);
  await expect(preview.getByRole('link')).toHaveCount(2);
  await preview.getByRole('link', { name: 'web' }).click();
  await expect(b.getByRole('dialog')).toContainText('https://example.test/page');
  await b.getByRole('button', { name: 'Cancel' }).click();
  await preview.getByRole('link', { name: 'List' }).click();
  await expect(url(b)).toHaveValue('http://localhost/one');
  expect(hits).toBe(0);
  await expect(b).toHaveTitle('TreePost');

  // Bob only views the project, but may edit another document that is shared on its own.
  await choose(a, 'Shop', 'New document…');
  await enterName(a, 'Notes');
  await write(a, 'From Ann');
  await save(a);
  await choose(a, 'Shop', 'Sharing…');
  await a.getByRole('button', { name: 'Remove Bob' }).click();
  await a.getByRole('button', { name: 'Stop sharing' }).click();
  await a.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(b, 'Shop')).toHaveCount(0);
  await shareProject(a, 'Notes', 'editor');
  await a.getByRole('button', { name: 'Add Bob as editor' }).click();
  await a.getByRole('button', { name: 'Done' }).click();
  await row(b, 'Notes').click();
  await expect(row(b, 'Shop')).toHaveCount(0);
  await b.getByRole('button', { name: 'Edit', exact: true }).click();
  await write(b, 'From Bob');
  await save(b);
  await a.getByRole('button', { name: 'Preview' }).click();
  await expect(a.getByRole('region', { name: 'Preview' })).toHaveText('From Bob');
});
