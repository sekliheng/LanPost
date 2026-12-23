import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { createMqttBroker } from '../servers/mqtt.ts';
import { TEST_TOKEN } from '../servers/websocket.ts';
import { expect, modifier, sidebar, test as base } from './launch.ts';
import { button, connect, log, openRequest, rows, url, write } from './realtime.ts';

/* eslint-disable no-empty-pattern -- Playwright requires this form. */
const test = base.extend<{ broker: { url: string; webUrl: string } }>({
  broker: async ({}, use) => {
    const { server, web, close } = await createMqttBroker();
    const ports: number[] = [];
    for (const one of [server, web]) {
      await new Promise<void>((resolve) => one.listen(0, '127.0.0.1', resolve));
      ports.push((one.address() as AddressInfo).port);
    }
    await use({ url: `mqtt://127.0.0.1:${ports[0]}`, webUrl: `ws://127.0.0.1:${ports[1]}/mqtt` });
    await close();
  },
});
/* eslint-enable no-empty-pattern */

const pane = (page: Page, name: RegExp) =>
  page.locator('#request').getByRole('tab', { name }).click();
const field = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });
const addSubscription = async (page: Page, number: number, topic: string) => {
  await button(page, 'Add a subscription').click();
  await field(page, `Topic of subscription ${number}`).fill(topic);
  await page.keyboard.press('Enter');
};

test('publishes, subscribes while connected, and keeps everything after a restart', async ({
  launch,
  broker,
}) => {
  const first = await launch();
  const { page } = first;
  await openRequest(page, 'MQTT', broker.url);
  await connect(page);
  await pane(page, /^Subscriptions/);
  await addSubscription(page, 1, 'home/+/light');
  await page.getByLabel('QoS of home/+/light').selectOption('1');
  await expect(page.locator('#request')).toContainText('Subscribed with QoS 1');
  await addSubscription(page, 2, 'closed/x');
  await expect(page.locator('#request')).toContainText('not allowed');

  await pane(page, /^Message/);
  await field(page, 'Topic').fill('home/+/light');
  await expect(page.locator('#request')).toContainText('only work in subscriptions');
  await field(page, 'Topic').fill('home/hall/light');
  await page.getByLabel('QoS of the message').selectOption('2');
  await page.getByLabel('Payload format').selectOption('text');
  await write(page, 'on');
  await button(page, 'Properties').click();
  await field(page, 'Content type').fill('text/plain');
  await page.keyboard.press(`${modifier}+Enter`);
  const sent = rows(page).filter({ hasText: 'Sent' });
  await expect(sent).toContainText('QoS 2');
  await expect(sent).toContainText('confirmed');
  const received = rows(page).filter({ hasText: 'Receivedhome/hall/light' });
  await received.getByRole('button').first().click();
  await expect(log(page).getByLabel('Properties')).toContainText('Content type:text/plain');
  await page.getByLabel('Topic to show').selectOption('home/hall/light');
  await expect(rows(page)).toHaveCount(2);

  await button(page, 'Save message…').click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Light on');
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${modifier}+s`);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Lamp');
  await page.keyboard.press('Enter');
  await expect(sidebar(page).getByRole('treeitem', { name: 'MQ Lamp' })).toBeVisible();
  await first.app.close();

  const again = (await launch()).page;
  await again.getByRole('tab', { name: 'MQ Lamp' }).click();
  await expect(url(again)).toHaveValue(broker.url);
  await connect(again);
  await expect(log(again)).toContainText('Subscribed to “home/+/light” with QoS 1');
  await pane(again, /^Message/);
  await button(again, 'Send Light on').click();
  await expect(rows(again).filter({ hasText: 'Receivedhome/hall/light' })).toHaveCount(1);
});

test('asks before it subscribes to everything', async ({ launch, broker }) => {
  const { page } = await launch();
  await openRequest(page, 'MQTT', broker.url);
  await connect(page);
  await pane(page, /^Subscriptions/);
  await addSubscription(page, 1, '#');
  const dialog = page.getByRole('dialog', { name: 'Subscribe to every topic?' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('checkbox', { name: 'Subscribe to #' })).not.toBeChecked();
  await expect(log(page)).not.toContainText('Subscribed');
  await page.getByRole('checkbox', { name: 'Subscribe to #' }).click();
  await dialog.getByRole('button', { name: 'Subscribe' }).click();
  await expect(log(page)).toContainText('Subscribed to “#”');
  await expect(page.getByRole('checkbox', { name: 'Subscribe to #' })).toBeChecked();
  // Once is enough.
  await button(page, 'Disconnect').click();
  await button(page, 'Connect').click();
  await expect(log(page)).toContainText('Connectedfor');
});

test('signs in over WebSocket, and explains a wrong password', async ({ launch, broker }) => {
  const { page } = await launch();
  await openRequest(page, 'MQTT', broker.webUrl);
  await pane(page, /^Auth/);
  await page.locator('#request').getByLabel('Type').selectOption('basic');
  await field(page, 'User name').fill('ann');
  await button(page, 'Connect').click();
  await expect(log(page).getByRole('alert')).toContainText('The user name or password is wrong');
  await page.locator('#request').getByLabel('Password', { exact: true }).fill(TEST_TOKEN);
  await connect(page);
  // Headers only make sense for the handshake of a WebSocket.
  await expect(page.locator('#request').getByRole('tab', { name: /^Headers/ })).toBeVisible();
  await url(page).fill(broker.url);
  await expect(page.locator('#request').getByRole('tab', { name: /^Headers/ })).toHaveCount(0);
});
