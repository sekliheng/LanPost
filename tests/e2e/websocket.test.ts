import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { createWebSocketServer } from '../servers/websocket.ts';
import { answerDialogs, enterName, expect, modifier, sidebar, test as base } from './launch.ts';
import { button, connect, log, openRequest, rows, url, write } from './realtime.ts';

/* eslint-disable no-empty-pattern -- Playwright requires this form. */
const test = base.extend<{ socketUrl: string }>({
  socketUrl: async ({}, use) => {
    const server = createWebSocketServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await use(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
    server.closeAllConnections();
    server.close();
  },
});
/* eslint-enable no-empty-pattern */

const openWebSocket = (page: Page, address: string) => openRequest(page, 'WebSocket', address);

test('connects, sends, saves messages and keeps them after a restart', async ({
  launch,
  socketUrl,
  folder,
}) => {
  const first = await launch();
  const { page } = first;
  await page.keyboard.press(`${modifier}+t`);
  await openWebSocket(page, `${socketUrl}/echo`);
  await expect(button(page, 'Send')).toBeDisabled();
  await expect(page.getByText('Connect to send messages.')).toBeVisible();
  await connect(page);
  await expect(page.getByRole('tab', { name: /Connected: .*echo/ })).toBeVisible();

  await write(page, '{"hi": there}');
  await expect(page.getByText(/^Not valid JSON/)).toBeVisible();
  await write(page, '{"hi": "there"}');
  await expect(page.getByText(/^Not valid JSON/)).toHaveCount(0);
  await page.keyboard.press(`${modifier}+Enter`);
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(1)).toContainText('Sent');
  const received = rows(page).nth(2);
  await expect(received).toContainText('Received{"hi": "there"}');

  // Its content, in several forms.
  await received.getByRole('button').first().click();
  await expect(received.locator('.view-lines')).toContainText('"hi": "there"');
  await button(page, 'Hex').click();
  await expect(received.locator('.view-lines')).toContainText('7b 22 68 69');
  await received.getByRole('button').first().click();

  // Filters and search.
  await button(page, 'Sent').click();
  await expect(rows(page)).toHaveCount(1);
  await button(page, 'All').click();
  await page.getByRole('searchbox', { name: 'Search messages' }).fill('THERE');
  await expect(rows(page)).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Search messages' }).fill('');
  const file = join(folder, 'log.json');
  await answerDialogs(first.app, file);
  await button(page, 'Export…').click();
  await expect(page.getByText(/^Saved “log.json”/)).toBeVisible();
  expect(readFileSync(file, 'utf8')).toContain('"type":"received"');

  await button(page, 'Save message…').click();
  await enterName(page, 'Greeting');
  await button(page, 'Send Greeting').click();
  await expect(rows(page)).toHaveCount(5);

  await page.keyboard.press(`${modifier}+s`);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Chat');
  await page.keyboard.press('Enter');
  await expect(sidebar(page).getByRole('treeitem', { name: 'WS Chat' })).toBeVisible();

  // Another tab does not end it. Closing the tab asks first.
  await page.keyboard.press(`${modifier}+t`);
  await page.getByRole('tab', { name: /Connected: .*Chat/ }).click();
  await expect(rows(page)).toHaveCount(5);
  await page.keyboard.press(`${modifier}+w`);
  await expect(page.getByRole('dialog', { name: 'Disconnect and close the tab?' })).toBeVisible();
  await button(page, 'Cancel').click();
  await button(page, 'Disconnect with a code…').click();
  await page.getByLabel('Close code').fill('4001');
  await page.getByLabel('Reason (optional)').fill('Bye');
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  await expect(rows(page).last()).toContainText('Closed with code 4001: Bye');
  await first.app.close();

  const second = await launch();
  await second.page.getByRole('tab', { name: 'WS Chat' }).click();
  await expect(url(second.page)).toHaveValue(`${socketUrl}/echo`);
  await connect(second.page);
  await button(second.page, 'Send Greeting').click();
  await expect(rows(second.page)).toHaveCount(3);
  await second.page.getByRole('button', { name: 'History' }).click();
  await expect(second.page.getByRole('navigation', { name: 'History' })).toContainText('WS');
});

test('shows why the server refused, and asks before leaving a workspace', async ({
  launch,
  socketUrl,
}) => {
  const { page } = await launch();
  await openWebSocket(page, `${socketUrl}/private`);
  await button(page, 'Connect').click();
  await expect(log(page).getByRole('alert')).toContainText('401 Unauthorized');
  await rows(page).last().getByRole('button').first().click();
  await expect(rows(page).last().locator('.view-lines')).toContainText('a token is needed');

  await url(page).fill(`${socketUrl}/echo`);
  await connect(page);
  await page.keyboard.press(`${modifier}+k`);
  await page.getByRole('option', { name: 'New workspace' }).click();
  await expect(page.getByRole('dialog')).toContainText('Close the open connection?');
  await button(page, 'Disconnect and continue').click();
  await enterName(page, 'Other');
  await expect(page.getByRole('tab', { name: /Connected/ })).toHaveCount(0);
});
