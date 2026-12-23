import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { createSocketIOServer } from '../servers/socketio.ts';
import { TEST_TOKEN } from '../servers/websocket.ts';
import { expect, modifier, sidebar, test as base } from './launch.ts';
import { button, connect, log, openRequest, rows, url, write } from './realtime.ts';

type Start = (version: 'v4' | 'v2') => Promise<string>;

/* eslint-disable no-empty-pattern -- Playwright requires this form. */
const test = base.extend<{ start: Start }>({
  start: async ({}, use) => {
    const running: { close(): unknown }[] = [];
    await use(async (version) => {
      const { server, io } = createSocketIOServer(version);
      running.push(io);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    for (const io of running) io.close();
  },
});
/* eslint-enable no-empty-pattern */

const pane = (page: Page, name: string | RegExp) =>
  page.locator('#request').getByRole('tab', { name }).click();
const event = (page: Page) => page.getByRole('combobox', { name: 'Event', exact: true });

for (const [version, server] of [
  ['v4', 'v4'],
  ['v3', 'v4'],
  ['v2', 'v2'],
] as const) {
  test(`version ${version} emits events and shows the acknowledgement`, async ({
    launch,
    start,
  }) => {
    const { page } = await launch();
    await openRequest(page, 'Socket.IO', await start(server));
    await pane(page, 'Settings');
    await page.getByLabel('Client version').selectOption(version);
    await connect(page);
    await expect(log(page)).toContainText(`"version":"${server}"`);
    await expect(page.locator('#request')).toBeVisible();

    await pane(page, 'Message');
    await expect(button(page, 'Send')).toBeEnabled();
    await event(page).fill('echo');
    await page.getByRole('checkbox', { name: 'Acknowledgement' }).check();
    if ((await button(page, 'Argument 1').count()) === 0) {
      await button(page, 'Add an argument').click();
    }
    await write(page, '{"hi": 1}');
    await page.keyboard.press(`${modifier}+Enter`);
    const ack = rows(page).filter({ hasText: 'acknowledgement' });
    await expect(ack).toContainText('["got it",1]');

    // From the answer to the message, and back.
    await ack.getByRole('button').first().click();
    await button(page, 'Show the message').click();
    await expect(button(page, 'Show the acknowledgement')).toBeVisible();
  });
}

test('keeps the event list and the auth payload after a restart', async ({ launch, start }) => {
  const address = await start('v4');
  const first = await launch();
  const { page } = first;
  await openRequest(page, 'Socket.IO', address);
  await pane(page, 'Settings');
  await page.getByRole('combobox', { name: 'Namespace' }).fill('/private');
  await button(page, 'Connect').click();
  await expect(log(page).getByRole('alert')).toContainText('refused the connection: not allowed');
  await expect(log(page).getByRole('alert')).toContainText('NO_TOKEN');

  await pane(page, 'Auth');
  await write(page, `{"token": "${TEST_TOKEN}"}`);
  await pane(page, 'Events');
  await page.getByRole('checkbox', { name: /Show all events/ }).uncheck();
  await button(page, 'Add an event').click();
  await page.getByRole('combobox', { name: 'Name of event 1' }).fill('question');
  await page.keyboard.press(`${modifier}+s`);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Chat');
  await page.keyboard.press('Enter');
  await expect(sidebar(page).getByRole('treeitem', { name: 'IO Chat' })).toBeVisible();
  await first.app.close();

  const second = await launch();
  const again = second.page;
  await again.getByRole('tab', { name: 'IO Chat' }).click();
  await expect(url(again)).toHaveValue(address);
  await connect(again);
  await pane(again, 'Message');
  await event(again).fill('ask');
  await button(again, 'Send').click();
  const question = rows(again).filter({ hasText: 'question' });
  await expect(question).toContainText('Are you there?');
  await expect(log(again)).not.toContainText('news');

  // Turning all events on works without connecting again.
  await pane(again, /^Events/);
  await again.getByRole('checkbox', { name: /Show all events/ }).check();
  await pane(again, 'Message');
  await event(again).fill('echo');
  await button(again, 'Send').click();
  await expect(rows(again).filter({ hasText: 'Receivedecho' })).toHaveCount(1);
  await again.getByLabel('Event to show').selectOption('question');
  await expect(rows(again)).toHaveCount(1);

  // The typed value is hidden until it is asked for.
  await pane(again, 'Auth');
  await expect(again.locator('#request')).not.toContainText(TEST_TOKEN);
  await button(again, 'Show and edit').click();
  await expect(again.locator('#request .view-lines')).toContainText(TEST_TOKEN);
});

test('suggests the right version when the server is older', async ({ launch, start }) => {
  const { page } = await launch();
  await openRequest(page, 'Socket.IO', await start('v2'));
  await button(page, 'Connect').click();
  await expect(log(page).getByRole('alert')).toContainText('Choose version 2');
});
