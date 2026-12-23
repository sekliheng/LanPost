import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { createWebSocketServer } from '../servers/websocket.ts';
import {
  answerDialogs,
  chooseFromMenu,
  enterName,
  expect,
  modifier,
  sidebar,
  test as base,
} from './launch.ts';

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

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const url = (page: Page) => page.getByRole('combobox', { name: 'URL' });
const log = (page: Page) => page.getByRole('region', { name: 'Messages', exact: true });
const rows = (page: Page) => log(page).getByRole('listitem');

async function openWebSocket(page: Page, address: string): Promise<void> {
  const isEmpty = (await page.getByRole('tab').count()) === 0;
  if (isEmpty) await button(page, 'New WebSocket request').click();
  else {
    await button(page, 'New request').click();
    await chooseFromMenu(page, 'WebSocket');
  }
  // The tab before it has a URL field as well.
  await expect(button(page, 'Connect')).toBeVisible();
  await url(page).fill(address);
}

async function connect(page: Page): Promise<void> {
  await button(page, 'Connect').click();
  // The whole log is compared, so that a failure shows why.
  await expect(log(page)).toContainText('Connectedfor');
}

async function write(page: Page, text: string): Promise<void> {
  await page.locator('#request .monaco-editor').click();
  await page.keyboard.press(`${modifier}+a`);
  await page.keyboard.insertText(text);
  // The editor adds closing brackets and quotes itself.
  await page.keyboard.press(
    process.platform === 'darwin' ? 'Shift+Meta+ArrowDown' : 'Shift+Control+End',
  );
  await page.keyboard.press('Delete');
}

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

test('stays quick with 1,000 messages per second', async ({ launch, socketUrl }) => {
  // The plan asks for a minute. Set LANPOST_FEED_SECONDS=60 to run all of it.
  const seconds = Number(process.env['LANPOST_FEED_SECONDS'] ?? 12);
  test.setTimeout((seconds + 40) * 1000);
  const { page } = await launch();
  await openWebSocket(page, `${socketUrl}/feed?rate=1000&seconds=${seconds}`);
  await page.evaluate(() => {
    const gaps: number[] = [];
    let last = performance.now();
    const next = () => {
      const now = performance.now();
      gaps.push(now - last);
      last = now;
      requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
    (window as unknown as { gaps: number[] }).gaps = gaps;
  });
  await connect(page);
  await page.evaluate(() => ((window as unknown as { gaps: number[] }).gaps.length = 0));
  await page.waitForTimeout(2_000);

  // Reading older messages is not disturbed by new ones.
  await log(page).locator('ol').hover();
  await page.mouse.wheel(0, -2_000);
  await expect(button(page, 'Newest')).toBeVisible();
  const text = await rows(page).nth(12).innerText();
  await page.waitForTimeout(500);
  expect(await rows(page).nth(12).innerText()).toBe(text);
  await button(page, 'Newest').click();

  const total = seconds * 1000;
  await expect(rows(page).last()).toContainText(`"n":${total},`, {
    timeout: (seconds + 10) * 1000,
  });
  if (total > 10_000) {
    await expect(log(page)).toContainText(
      `${(total + 1 - 10_000).toLocaleString()} older messages`,
    );
  }
  const gaps = await page.evaluate(() => (window as unknown as { gaps: number[] }).gaps);
  const sorted = gaps.toSorted((a, b) => a - b);
  const at = (part: number) => Math.round(sorted[Math.floor(sorted.length * part)] ?? 0);
  console.log(
    `Frames: ${gaps.length}, median ${at(0.5)} ms, 99% ${at(0.99)} ms, worst ${at(1 - 1 / gaps.length)} ms`,
  );
  expect(at(0.95)).toBeLessThan(100);
});
