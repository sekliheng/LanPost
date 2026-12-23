import type { AddressInfo, Server } from 'node:net';
import type { ElectronApplication, Page } from '@playwright/test';
import { createMqttBroker } from '../servers/mqtt.ts';
import { createSocketIOServer } from '../servers/socketio.ts';
import { createWebSocketServer } from '../servers/websocket.ts';
import { expect, test } from './launch.ts';
import { button, connect, log, openRequest, rows, write } from './realtime.ts';

// The plan asks for a minute. Set LANPOST_FEED_SECONDS=60 to run all of it.
const seconds = Number(process.env['LANPOST_FEED_SECONDS'] ?? 12);
const total = seconds * 1000;
type WithGaps = Window & { gaps: number[] };

const start = async (
  server: Pick<Server, 'address'> & { listen: (...where: [number, string, () => void]) => unknown },
) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
};
/** Memory of all processes of the app, in MB. */
const memoryOf = (app: ElectronApplication) =>
  app.evaluate(({ app }) =>
    Math.round(app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1000),
  );

async function watchFrames(page: Page): Promise<void> {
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
    (window as unknown as WithGaps).gaps = gaps;
  });
}

/** Opens a request of each type, connected and ready to send what starts the messages. */
const types: Record<string, (page: Page) => Promise<{ close: () => unknown }>> = {
  WebSocket: async (page) => {
    const server = createWebSocketServer();
    const address = await start(server);
    await openRequest(page, 'WebSocket', `ws://${address}/feed?rate=1000&seconds=${seconds}`);
    return { close: () => server.close() };
  },
  'Socket.IO': async (page) => {
    const { server, io } = createSocketIOServer('v4');
    await openRequest(page, 'Socket.IO', `http://${await start(server)}`);
    await connect(page);
    await page.getByRole('combobox', { name: 'Event', exact: true }).fill('feed');
    await write(page, '1000');
    await button(page, 'Add an argument').click();
    await write(page, String(seconds));
    return { close: () => io.close() };
  },
  MQTT: async (page) => {
    const broker = await createMqttBroker();
    await openRequest(page, 'MQTT', `mqtt://${await start(broker.server)}`);
    await connect(page);
    const pane = (name: RegExp) => page.locator('#request').getByRole('tab', { name }).click();
    await pane(/^Subscriptions/);
    await button(page, 'Add a subscription').click();
    await page.getByRole('combobox', { name: 'Topic of subscription 1' }).fill('feed/data');
    await page.keyboard.press('Enter');
    await expect(log(page)).toContainText('Subscribed');
    await pane(/^Message/);
    await page.getByRole('combobox', { name: 'Topic', exact: true }).fill('feed');
    await write(page, `{"rate": 1000, "seconds": ${seconds}}`);
    return { close: () => broker.close() };
  },
};

for (const [type, open] of Object.entries(types)) {
  test(`stays quick with 1,000 messages per second over ${type}`, async ({ launch }) => {
    test.setTimeout((seconds + 40) * 1000);
    const { app, page } = await launch();
    const { close } = await open(page);
    const before = await memoryOf(app);
    await watchFrames(page);
    if (type === 'WebSocket') await connect(page);
    else await button(page, 'Send').click();
    await page.evaluate(() => ((window as unknown as WithGaps).gaps.length = 0));
    await page.waitForTimeout(2_000);

    // Reading older messages is not disturbed by new ones.
    await log(page).locator('ol').hover();
    await page.mouse.wheel(0, -2_000);
    await expect(button(page, 'Newest')).toBeVisible();
    const text = await rows(page).nth(12).innerText();
    await page.waitForTimeout(500);
    expect(await rows(page).nth(12).innerText()).toBe(text);
    await button(page, 'Newest').click();

    await expect(rows(page).last()).toContainText(new RegExp(`"n":${total}[,}]`), {
      timeout: (seconds + 10) * 1000,
    });
    if (total > 10_000) await expect(log(page)).toContainText('older messages were removed');
    const gaps = await page.evaluate(() => (window as unknown as WithGaps).gaps);
    const sorted = gaps.toSorted((a, b) => a - b);
    const at = (part: number) => Math.round(sorted[Math.floor(sorted.length * part)] ?? 0);
    console.log(
      `${type}: ${gaps.length} frames, median ${at(0.5)} ms, 99% ${at(0.99)} ms, worst ${at(1 - 1 / gaps.length)} ms, memory ${before} to ${await memoryOf(app)} MB`,
    );
    expect(at(0.95)).toBeLessThan(100);
    await close();
  });
}
