import { expect, test } from './launch.ts';

test('looks for updates when asked, and opens the download page', async ({ launch, serve }) => {
  let version = '99.0.0';
  let checks = 0;
  const address = await serve((_, response) => {
    checks++;
    response.end(JSON.stringify({ tag_name: `v${version}` }));
  });
  process.env['LANPOST_TEST_RELEASE'] = address;
  const { app, page } = await launch();
  delete process.env['LANPOST_TEST_RELEASE'];
  // Stands in for the user's browser.
  await app.evaluate(({ shell }) => {
    shell.openExternal = (url) => {
      (globalThis as { opened?: string }).opened = url;
      return Promise.resolve();
    };
  });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(button('Check for updates')).toBeVisible();
  expect(checks).toBe(0);

  await button('Check for updates').click();
  await expect(page.getByText('Version 99.0.0 is available.')).toBeVisible();
  await button('Check for updates').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/updates.png' });
  await button('Open the download page').click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as { opened?: string }).opened))
    .toBe('https://github.com/sekliheng/TreePost/releases/tag/v99.0.0');

  version = '0.0.1';
  await button('Check for updates').click();
  await expect(page.getByText('TreePost is up to date.')).toBeVisible();
  await expect(button('Open the download page')).toHaveCount(0);
  expect(checks).toBe(2);
});

test('says why it could not look for updates', async ({ launch }) => {
  const { page } = await launch();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Check for updates' }).click();
  await expect(page.getByText(/Could not check for updates\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check for updates' })).toBeEnabled();
});
