import type { Page } from '@playwright/test';
import { chooseFromMenu, enterName, expect, modifier, sidebar, test } from './launch.ts';

const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
const row = (page: Page, name: string) => sidebar(page).getByRole('treeitem', { name });
const openNetwork = (page: Page) =>
  page.getByRole('button', { name: 'Network', exact: true }).click();
const turnOn = async (page: Page) => {
  await openNetwork(page);
  await page.getByRole('switch', { name: 'Share on the local network' }).click();
  await expect(page.getByText(/^On, at 127\.0\.0\.1:/)).toBeVisible();
};

async function saveRequest(page: Page, address: string, name: string): Promise<void> {
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(address);
  await page.keyboard.press(`${modifier}+s`);
  await enterName(page, name);
}

async function createProject(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Create a project' }).click();
  await enterName(page, name);
}

async function shareProject(page: Page, name: string): Promise<string> {
  await row(page, name).click({ button: 'right' });
  await chooseFromMenu(page, 'Share on local network…');
  await page.getByRole('button', { name: 'Share project' }).click();
  await page.getByRole('button', { name: 'Create invite code' }).click();
  return page.getByRole('textbox', { name: 'Invite code' }).inputValue();
}

test('pairs with a code, updates live, and lets a viewer send but not change', async ({
  launch,
  serve,
}) => {
  const server = await serve((request, response) => response.end(`got ${request.url}`));
  const [{ page: a }, { page: b }] = await Promise.all([
    launch('a', 'Ann'),
    launch('b', 'Bob Lee'),
  ]);
  await createProject(a, 'Shop');
  await saveRequest(a, `${server}/one`, 'List');
  await turnOn(a);
  await turnOn(b);
  const code = await shareProject(a, 'Shop');

  await b.getByRole('textbox', { name: 'Invite code' }).fill(code);
  await b.getByRole('button', { name: 'Join with code' }).click();
  await expect(row(b, 'Shared with me')).toBeVisible();
  await expect(a.getByText('Bob Lee joined “Shop” with your invite code.')).toBeVisible();
  await expect(a.getByRole('button', { name: 'Remove Bob Lee' })).toBeVisible();
  await a.getByRole('button', { name: 'Done' }).click();

  // Bob sends the request from his own computer.
  await row(b, 'Shop').click();
  await row(b, 'List').click();
  await expect(b.getByText(/^Shared by Ann\./)).toBeVisible();
  await b.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(b.locator('#response .view-lines')).toContainText('got /one');

  // Ann sees what he has open, and her change reaches him within a second.
  await a.getByRole('tab', { name: /List/ }).click();
  await expect(a.getByRole('button', { name: 'Bob Lee is viewing “List”' })).toBeVisible();
  await expect(b.getByRole('button', { name: 'Ann is viewing “List”' })).toBeVisible();
  await url(a).fill(`${server}/two`);
  await a.keyboard.press(`${modifier}+s`);
  await expect(url(b)).toHaveValue(`${server}/two`, { timeout: 1_000 });

  // The menu offers nothing that would change it, and saving makes a copy.
  await row(b, 'List').click({ button: 'right' });
  await expect(b.getByRole('menuitem')).toHaveText(['Open']);
  await b.keyboard.press('Escape');
  await url(b).fill(`${server}/mine`);
  await b.keyboard.press(`${modifier}+s`);
  await expect(b.getByRole('heading', { name: 'Save a copy' })).toBeVisible();
  await enterName(b, 'My list');
  await expect(url(b)).toHaveValue(`${server}/mine`);
  await expect(url(a)).toHaveValue(`${server}/two`);

  // Removing him takes effect at once.
  await row(b, 'List').first().click();
  await row(a, 'Shop').click({ button: 'right' });
  await chooseFromMenu(a, 'Sharing…');
  await a.getByRole('button', { name: 'Remove Bob Lee' }).click();
  await expect(row(b, 'Shared with me')).toHaveCount(0);
  await expect(b.getByText('“Shop” from Ann is no longer shared with you.')).toBeVisible();
  await expect(b.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab')).toHaveCount(2);
});

test('joins from the list after both compare fingerprints', async ({ launch }) => {
  // Other tests that run now can be on the list too.
  const id = Math.random().toString(36).slice(2, 8);
  const [{ page: a }, { page: b }] = await Promise.all([
    launch('a', `Ann ${id}`),
    launch('b', 'Bob'),
  ]);
  await createProject(a, 'Shop');
  await turnOn(a);
  await turnOn(b);
  await b.getByRole('button', { name: `Ask Ann ${id} to join` }).click({ timeout: 20_000 });
  const question = a.getByRole('alert', { name: 'Bob wants to join' });
  await expect(question).toBeVisible();
  const read = (page: Page, label: string) =>
    page.getByLabel(label, { exact: true }).last().innerText();
  await expect(b.getByRole('heading', { name: `Joining Ann ${id}` })).toBeVisible();
  expect(await read(a, 'Their device')).toBe(await read(b, 'Your device'));
  expect(await read(b, 'Their device')).toBe(await read(a, 'Your device'));

  await b.getByRole('button', { name: 'They match' }).click();
  await expect(b.getByText(`Waiting for Ann ${id} to accept…`)).toBeVisible();
  // Nothing is chosen for her, so she has to say what he may see.
  await expect(question.getByRole('button', { name: /accept/ })).toBeDisabled();
  await question.getByRole('checkbox', { name: 'Shop' }).check();
  await question.getByRole('button', { name: /accept/ }).click();
  await expect(row(b, 'Shop')).toBeVisible();
  await expect(b.getByRole('dialog')).toHaveCount(0);
});

test('warns about secrets, and lets each person add their own', async ({ launch, serve }) => {
  const server = await serve((request, response) =>
    response.end(`auth ${request.headers.authorization} key ${request.headers['x-key']}`),
  );
  const [{ page: a }, { page: b }] = await Promise.all([launch('a', 'Ann'), launch('b', 'Bob')]);
  await createProject(a, 'Shop');
  await saveRequest(a, server, 'List');
  await a.getByRole('tab', { name: 'Headers' }).click();
  await a.getByRole('combobox', { name: 'New header name' }).fill('X-Key');
  await a.getByRole('combobox', { name: 'header 1 value' }).fill('{{key}}');
  await a.getByRole('tab', { name: 'Auth' }).click();
  await a.getByLabel('Type').selectOption('bearer');
  await a.getByLabel('Token', { exact: true }).fill('of-ann');
  await a.keyboard.press(`${modifier}+s`);
  await turnOn(a);
  const code = await shareProject(a, 'Shop');
  await expect(a.getByRole('region', { name: 'Possible secrets' })).toHaveCount(0);
  await a.getByRole('button', { name: 'Done' }).click();

  // A value that looks secret is not sent before Ann has decided.
  await row(a, 'Shop').click({ button: 'right' });
  await chooseFromMenu(a, 'Auth and variables');
  await a.getByLabel('New variable value').fill('key-of-ann');
  await a.getByLabel('New variable name').fill('api_key');
  await a.keyboard.press('Enter');
  await a.getByRole('button', { name: 'Keep it private' }).click();
  await expect(a.getByText('Secret, never shared')).toBeVisible();
  await a.getByLabel('variable 1 name').fill('key');

  await turnOn(b);
  await b.getByRole('textbox', { name: 'Invite code' }).fill(code);
  await b.getByRole('button', { name: 'Join with code' }).click();
  await row(b, 'Shop').click({ button: 'right' });
  await chooseFromMenu(b, 'Auth and variables');
  await expect(b.getByLabel('variable 1 name')).toHaveValue('key');
  await expect(b.getByLabel('variable 1 name')).toHaveAttribute('readonly', '');
  await b.getByPlaceholder('Add your own value').fill('key-of-bob');
  await row(b, 'Shop').click();
  await row(b, 'List').click();
  await b.getByRole('tab', { name: 'Auth' }).click();
  await b.getByPlaceholder('Add your own value').fill('of-bob');
  await expect(b.getByRole('tab', { name: /List/ })).not.toHaveAccessibleName(/not saved/);
  await b.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(b.locator('#response .view-lines')).toContainText(
    'auth Bearer of-bob key key-of-bob',
  );

  // The warning also comes for what is typed later.
  await a.getByRole('tab', { name: /List/ }).click();
  await url(a).fill(`${server}/?token=abcdef123`);
  await a.keyboard.press(`${modifier}+s`);
  await expect(a.getByRole('heading', { name: 'Share what looks like a secret?' })).toBeVisible();
  await a.getByRole('button', { name: 'Cancel' }).click();
  await expect(url(b)).toHaveValue(server);
});
