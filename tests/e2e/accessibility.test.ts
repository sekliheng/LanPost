import type { AddressInfo } from 'node:net';
import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { createMqttBroker } from '../servers/mqtt.ts';
import { createSocketIOServer } from '../servers/socketio.ts';
import { createWebSocketServer } from '../servers/websocket.ts';
import { chooseFromMenu, enterName, expect, modifier, test } from './launch.ts';
import { createProject, openNetwork, row, saveRequest, turnOn, url } from './two.ts';

/** Problems on the screen as it is now, each with the elements that have it. */
async function check(page: Page, screen: string): Promise<string[]> {
  // Wait for fades to end, or half-visible text counts as too pale.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page })
    // The other mode opens a second page, which Electron cannot do.
    .setLegacyMode()
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return violations.flatMap(({ id, nodes }) =>
    nodes.map(({ target, failureSummary }) => {
      const [, reason = ''] = (failureSummary ?? '').split('\n');
      return `${screen}: ${id} at ${target.join(' ')}: ${reason.trim()}`;
    }),
  );
}

for (const theme of ['light', 'dark'] as const) {
  test(`screens have names, roles and enough contrast in ${theme}`, async ({ launch, serve }) => {
    const address = await serve((_, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.setHeader('Set-Cookie', 'visit=1');
      response.end('{"ok":true,"count":2}');
    });
    const { app, page } = await launch();
    await app.evaluate(({ nativeTheme }, source) => {
      nativeTheme.themeSource = source;
    }, theme);
    const problems: string[] = [];
    const look = async (screen: string) => problems.push(...(await check(page, screen)));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const close = async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    };

    await look('empty');
    await createProject(page, 'Shop');
    await saveRequest(page, `${address}/items?id=1`, 'List');
    await page.keyboard.press(`${modifier}+Enter`);
    await expect(page.getByTestId('response').getByText('200')).toBeVisible();
    await look('params');
    await url(page).fill(`${address}/items?name={{missing}}`);
    await look('undefined variable');
    for (const tab of ['Headers', 'Body', 'Auth', 'Scripts', 'Settings']) {
      await page.getByTestId('request').getByRole('tab', { name: tab }).click();
      await look(tab);
    }
    for (const tab of ['Headers', 'Cookies', 'Timing', 'Tests']) {
      const found = page.getByTestId('response').getByRole('tab', { name: tab });
      if ((await found.count()) === 0) continue;
      await found.click();
      await look(`response ${tab}`);
    }
    await page.keyboard.press(`${modifier}+j`);
    await look('console');
    await page.keyboard.press(`${modifier}+j`);

    const server = createWebSocketServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const socket = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await row(page, 'Shop').click({ button: 'right' });
    await chooseFromMenu(page, 'New WebSocket request');
    await look('WebSocket');
    await url(page).fill(`${socket}/headers`);
    await button('Connect').click();
    const messages = page.getByRole('region', { name: 'Messages', exact: true });
    await expect(messages.getByRole('listitem')).toHaveCount(2);
    await button('Save message…').click();
    await enterName(page, 'Hello');
    await messages.getByRole('listitem').last().getByRole('button').click();
    await expect(messages.locator('.view-lines')).toContainText('headers');
    await look('message');
    // Arrow keys go through the list.
    await page.keyboard.press('ArrowUp');
    await expect(messages.getByRole('listitem').first().getByRole('button')).toBeFocused();
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await look('WebSocket settings');
    await button('Disconnect with a code…').click();
    await look('disconnect');
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
    await url(page).fill(`${socket}/none`);
    await button('Connect').click();
    await expect(messages.getByRole('alert')).toBeVisible();
    await look('refused');
    server.close();

    const io = createSocketIOServer('v4');
    await new Promise<void>((resolve) => io.server.listen(0, '127.0.0.1', resolve));
    await row(page, 'Shop').click({ button: 'right' });
    await chooseFromMenu(page, 'New Socket.IO request');
    // The tab before it has a URL field as well.
    await expect(page.getByPlaceholder(/http:/)).toBeVisible();
    await url(page).fill(`http://127.0.0.1:${(io.server.address() as AddressInfo).port}`);
    await button('Connect').click();
    await expect(messages).toContainText('news');
    await button('Add an argument').click();
    await look('Socket.IO');
    await page.getByRole('tab', { name: 'Events', exact: true }).click();
    await button('Add an event').click();
    await look('Socket.IO events');
    await page.getByRole('tab', { name: 'Auth', exact: true }).click();
    await look('Socket.IO auth');
    await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    await look('Socket.IO settings');
    await button('Disconnect').click();
    await expect(button('Connect')).toBeVisible();
    io.io.close();

    const mqtt = await createMqttBroker();
    await new Promise<void>((resolve) => mqtt.server.listen(0, '127.0.0.1', resolve));
    await row(page, 'Shop').click({ button: 'right' });
    await chooseFromMenu(page, 'New MQTT request');
    await expect(page.getByPlaceholder(/mqtt:/)).toBeVisible();
    await url(page).fill(`mqtt://127.0.0.1:${(mqtt.server.address() as AddressInfo).port}`);
    await button('Connect').click();
    const part = (name: RegExp) => page.locator('#request').getByRole('tab', { name }).click();
    await part(/^Subscriptions/);
    for (const [i, topic] of ['a/#', 'closed/x'].entries()) {
      await button('Add a subscription').click();
      await page.getByRole('combobox', { name: `Topic of subscription ${i + 1}` }).fill(topic);
      await page.keyboard.press('Enter');
    }
    await expect(page.getByText(/Subscribed with QoS 0/)).toBeVisible();
    await look('MQTT subscriptions');
    await part(/^Message/);
    await page.getByRole('combobox', { name: 'Topic', exact: true }).fill('a/b');
    await look('MQTT message');
    await button('Properties').click();
    await page.getByRole('combobox', { name: 'Content type' }).fill('text/plain');
    await button('Add a user property').click();
    await look('MQTT properties');
    await button('Send').click();
    const got = messages.getByRole('listitem').filter({ hasText: 'Received' });
    await got.getByRole('button').first().click();
    await expect(messages.getByLabel('Properties')).toContainText('text/plain');
    await look('MQTT log');
    await part(/^Last will/);
    await page.getByRole('checkbox', { name: /last will/ }).check();
    await look('MQTT last will');
    await part(/^Settings/);
    await page.getByRole('combobox', { name: 'Client ID' }).fill('mine');
    await look('MQTT settings');
    await part(/^Auth/);
    await look('MQTT auth');
    await button('Disconnect').click();
    await expect(button('Connect')).toBeVisible();
    await mqtt.close();

    await row(page, 'Shop').click({ button: 'right' });
    await look('menu');
    await chooseFromMenu(page, 'New document…');
    await enterName(page, 'Notes');
    await look('document');
    for (const item of ['Auth, scripts and variables', 'API docs', 'Run…', 'Activity']) {
      await row(page, 'Shop').click({ button: 'right' });
      await chooseFromMenu(page, item);
      await look(item);
    }
    await row(page, 'Shop').click({ button: 'right' });
    await chooseFromMenu(page, 'Export…');
    await look('export');
    await close();
    await button('Import').click();
    await look('import');
    await close();
    await page.keyboard.press(`${modifier}+k`);
    await look('palette');
    await close();

    await button('Settings').click();
    await look('settings');
    await openNetwork(page);
    await look('network, off');
    await turnOn(page);
    await look('network, on');
    await row(page, 'Shop').click({ button: 'right' });
    await chooseFromMenu(page, 'Share on local network…');
    await look('share');
    await close();
    for (const view of ['Environments', 'History']) {
      await button(view).click();
      await look(view);
    }
    expect([...new Set(problems)]).toEqual([]);
  });
}

test('moves a request into another folder by keyboard alone', async ({ launch }) => {
  const { page } = await launch();
  await createProject(page, 'Shop');
  await saveRequest(page, 'http://localhost/items', 'List');
  await row(page, 'Shop').click({ button: 'right' });
  await chooseFromMenu(page, 'New folder…');
  await enterName(page, 'Orders');
  await expect(row(page, 'List')).toHaveAttribute('aria-level', '2');
  await row(page, 'List').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Move to…' })).toBeVisible();
  await page.keyboard.type('Move');
  // The menu follows what is typed a moment later.
  await expect(page.locator('[data-highlighted]')).toHaveText('Move to…');
  await page.keyboard.press('Enter');
  // The window itself stays in the background, so "focused" would never be true here.
  const focused = () => page.evaluate(() => document.activeElement?.id);
  await expect.poll(focused).toBe('move-place');
  await expect(page.getByLabel('Move to').getByRole('option')).toHaveText([/Orders/]);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await row(page, 'Orders').click();
  await expect(row(page, 'List')).toHaveAttribute('aria-level', '3');
});

test('closes a tab by keyboard, and stays in the list of tabs', async ({ launch }) => {
  const { page } = await launch();
  for (let i = 0; i < 2; i++) await page.keyboard.press(`${modifier}+t`);
  const tabs = page.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await tabs.last().focus();
  await page.keyboard.press('Delete');
  await expect(tabs).toHaveCount(1);
  const role = () => page.evaluate(() => document.activeElement?.role);
  await expect.poll(role).toBe('tab');
});
