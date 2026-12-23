import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFromMenu, enterName, expect, modifier, sidebar, test } from './launch.ts';

const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true }).click();
const responseBody = (page: Page) => page.locator('#response .monaco-editor .view-lines');
const environments = (page: Page) => page.getByRole('navigation', { name: 'Environments' });
const picker = (page: Page) => page.getByRole('button', { name: /^Environment: / });

async function createProject(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Create a project' }).click();
  await enterName(page, 'Shop');
}

async function addVariable(page: Page, name: string, value: string, isSecret = false) {
  if (isSecret) await page.getByRole('button', { name: 'Make the new variable secret' }).click();
  await page.getByLabel('New variable value').fill(value);
  await page.getByLabel('New variable name').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('New variable name')).toHaveValue('');
}

async function addEnvironment(page: Page, name: string) {
  await environments(page).getByRole('button', { name: 'New environment in Shop' }).click();
  await enterName(page, name);
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('keeps the cursor in place after a suggestion, however slow the computer', async ({
  launch,
}) => {
  const { page } = await launch();
  await page.keyboard.press(`${modifier}+t`);
  // Frames come late, as on a busy computer.
  await page.evaluate(() => {
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => callback(performance.now()), 200);
  });
  await url(page).pressSequentially('http://localhost/{{$gu/end');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('i');
  await page.keyboard.press('Enter');
  await url(page).pressSequentially('/abcdef', { delay: 60 });
  await expect(url(page)).toHaveValue('http://localhost/{{$guid}}/abcdef/end');
});

test('switches environments, and shows and flags variables', async ({ launch, serve }) => {
  const addresses = await Promise.all(
    ['dev', 'live'].map((name) =>
      serve((request, response) =>
        response.end(`${name} ${request.url} ${request.headers['x-token']}`),
      ),
    ),
  );
  const { page } = await launch();
  await createProject(page);
  await page.getByRole('button', { name: 'Environments', exact: true }).click();
  for (const [index, name] of ['Dev', 'Live'].entries()) {
    await addEnvironment(page, name);
    await addVariable(page, 'base', addresses[index] ?? '');
    await addVariable(page, 'token', `s3cret-${name}`, true);
  }
  await expect(page.getByText('Secret, never shared')).toBeVisible();

  await page.keyboard.press(`${modifier}+t`);
  await expect(picker(page)).toHaveText('Live');
  // Names are suggested after "{{".
  await url(page).pressSequentially('{{ba');
  await expect(page.getByRole('option', { name: /^base/ })).toContainText(addresses[1] ?? '');
  await page.keyboard.press('Enter');
  await expect(url(page)).toHaveValue('{{base}}');
  await url(page).pressSequentially('/x?a={{nope}}');
  await expect(url(page)).toHaveAccessibleDescription(/base: http.*nope: Not defined/);
  await page.locator('form [data-variable]', { hasText: 'nope' }).hover({ force: true });
  await expect(page.getByRole('tooltip')).toContainText('Not defined');

  await send(page);
  await expect(page.getByText('The variable “nope” is not defined.')).toBeVisible();
  await url(page).fill('{{base}}/x');
  await page.getByRole('tab', { name: 'Headers' }).first().click();
  await page.getByRole('combobox', { name: 'New header name' }).fill('X-Token');
  await page.getByRole('combobox', { name: 'header 1 value' }).fill('{{token}}');
  await send(page);
  await expect(responseBody(page)).toContainText('live /x s3cret-Live');

  await picker(page).click();
  await chooseFromMenu(page, 'Dev');
  await expect(picker(page)).toHaveText('Dev');
  await send(page);
  await expect(responseBody(page)).toContainText('dev /x s3cret-Dev');

  await page.keyboard.press(`${modifier}+j`);
  const log = page.getByRole('region', { name: 'Console' });
  await expect(log).toBeVisible();
  await expect(log).not.toContainText('s3cret');
});

test('keeps variables and typed passwords, encrypted, across a restart', async ({
  launch,
  serve,
  folder,
}) => {
  const address = await serve((request, response) =>
    response.end(String(request.headers.authorization)),
  );
  const first = await launch();
  const { page } = first;
  await createProject(page);
  await sidebar(page).getByText('Shop', { exact: true }).click({ button: 'right' });
  await chooseFromMenu(page, 'Auth, scripts and variables');
  await page.getByRole('combobox', { name: 'Type' }).selectOption('Basic');
  await page.getByRole('combobox', { name: 'User name' }).fill('{{user}}');
  await page.getByLabel('Password', { exact: true }).fill('pass-w0rd');
  await addVariable(page, 'user', 'ann');
  await page.getByLabel('variable 1 value on this computer', { exact: true }).fill('bob');

  // A new request in the project takes the auth of the project.
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(address);
  await page.getByRole('tab', { name: 'Auth' }).click();
  await expect(page.getByText('Uses Basic from “Shop”.')).toBeVisible();
  await send(page);
  const expected = `Basic ${Buffer.from('bob:pass-w0rd').toString('base64')}`;
  await expect(responseBody(page)).toContainText(expected);
  await first.app.close();

  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.name.startsWith('data.sqlite'),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(readFileSync(join(file.parentPath, file.name)).includes('pass-w0rd')).toBe(false);
  }

  const second = await launch();
  await second.page.getByRole('tab', { name: 'Shop' }).click();
  await expect(second.page.getByLabel('Password', { exact: true })).toHaveValue('');
  await second.page.getByRole('button', { name: 'Show Password' }).click();
  await expect(second.page.getByLabel('Password', { exact: true })).toHaveValue('pass-w0rd');
  await expect(
    second.page.getByLabel('variable 1 value on this computer', { exact: true }),
  ).toHaveValue('bob');
});

test('does not change a saved password until the request is saved', async ({ launch, serve }) => {
  const address = await serve((request, response) =>
    response.end(String(request.headers.authorization)),
  );
  const { page } = await launch();
  await createProject(page);
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(address);
  await page.getByRole('tab', { name: 'Auth' }).click();
  await page.getByRole('combobox', { name: 'Type' }).selectOption('Bearer token');
  const token = page.getByLabel('Token', { exact: true });
  await token.fill('first');
  await page.keyboard.press(`${modifier}+s`);
  await enterName(page, 'Ping');
  await expect(page.getByRole('tab', { name: /not saved/ })).toHaveCount(0);

  await token.fill('second');
  await send(page);
  await expect(responseBody(page)).toContainText('Bearer second');
  await page.getByTitle('Close Ping').click();
  await page.getByRole('button', { name: 'Don’t save' }).click();
  await sidebar(page).getByText('Ping', { exact: true }).dblclick();
  await send(page);
  await expect(responseBody(page)).toContainText('Bearer first');
});

test('signs in with OAuth 2.0 through the system browser', async ({ launch, serve }) => {
  const server = await serve((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://h');
    if (pathname === '/authorize') {
      const back = new URL(searchParams.get('redirect_uri') ?? '');
      back.searchParams.set('state', searchParams.get('state') ?? '');
      back.searchParams.set('code', 'c');
      response.writeHead(302, { Location: back.href }).end();
    } else if (pathname === '/token') {
      response.end(JSON.stringify({ access_token: 'granted', expires_in: 3600 }));
    } else response.end(String(request.headers.authorization));
  });
  const { app, page } = await launch();
  // Stands in for the user's browser.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (address) => void (await fetch(address));
  });
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(`${server}/api`);
  await page.getByRole('tab', { name: 'Auth' }).click();
  await page.getByRole('combobox', { name: 'Type' }).selectOption('OAuth 2.0');
  await page.getByRole('combobox', { name: 'Grant' }).selectOption('Authorization code with PKCE');
  await page.getByRole('combobox', { name: 'Authorization URL' }).fill(`${server}/authorize`);
  await page.getByRole('combobox', { name: 'Token URL' }).fill(`${server}/token`);
  await page.getByRole('combobox', { name: 'Client ID' }).fill('app');
  await page.getByRole('button', { name: 'Get token' }).click();
  await expect(page.getByText(/Token saved, valid until/)).toBeVisible();
  await send(page);
  await expect(responseBody(page)).toContainText('Bearer granted');
  await page.getByRole('button', { name: 'Forget token' }).click();
  await expect(page.getByText('No token yet.')).toBeVisible();
});

test('shows, edits and deletes cookies', async ({ launch, serve }) => {
  const address = await serve((request, response) => {
    if (request.url === '/login') response.setHeader('Set-Cookie', 'id=abc; Path=/; HttpOnly');
    response.end(`cookies: ${request.headers.cookie ?? 'none'}`);
  });
  const { page } = await launch();
  await page.keyboard.press(`${modifier}+t`);
  await url(page).fill(`${address}/login`);
  await send(page);
  await expect(responseBody(page)).toContainText('cookies: none');
  await page.getByRole('button', { name: 'Cookies', exact: true }).click();
  const table = page.getByRole('table', { name: 'Cookies', exact: true });
  await expect(table).toContainText('HttpOnly');
  await page.getByRole('button', { name: 'Edit id' }).click();
  await page.getByRole('textbox', { name: 'Value' }).fill('changed');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(table).toContainText('changed');

  await page.getByRole('tab', { name: /login/ }).click();
  await send(page);
  await expect(responseBody(page)).toContainText('cookies: id=changed');
  await page.getByRole('tab', { name: 'Cookies', exact: true }).first().click();
  await page.getByRole('button', { name: 'Delete id' }).click();
  await expect(page.getByText('No cookies yet.')).toBeVisible();
});
