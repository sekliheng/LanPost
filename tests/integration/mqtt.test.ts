import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import type { IClientOptions } from 'mqtt';
import { connect as connectClient } from 'mqtt';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import {
  emptyConnections,
  emptyOutgoing,
  type ConnectionOf,
  type ListenerOf,
  type OutgoingOf,
} from '../../src/shared/realtime/request.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import { createMqttBroker } from '../servers/mqtt.ts';
import { TEST_TOKEN } from '../servers/websocket.ts';
import { setUpConnections, until } from './connectionHelpers.ts';
import { temporaryFolder } from './helpers.ts';
import { listen, makeCertificate, startProxy } from './httpServers.ts';

type Settings = ConnectionOf<'mqtt'>;
type Message = OutgoingOf<'mqtt'>;

const publish = (topic: string, text: string, changes: Partial<Message> = {}): Message => ({
  ...{ ...emptyOutgoing.mqtt, topic, payload: { format: 'text', text } },
  ...changes,
});
const subscription = (
  topic: string,
  changes: Partial<ListenerOf<'mqtt'>> = {},
): ListenerOf<'mqtt'> => ({
  ...{ type: 'mqtt', id: crypto.randomUUID(), topic, qos: 0, enabled: true },
  ...{ color: 'teal', description: '', ...changes },
});

async function start(options: Parameters<typeof createMqttBroker>[0] = {}) {
  const made = await createMqttBroker(options);
  onTestFinished(() => made.close());
  const [port, webPort] = [await listen(made.server), await listen(made.web)];
  const url = `${options.tls ? 'mqtts' : 'mqtt'}://127.0.0.1:${port}`;
  return { ...made, port, url, webUrl: `ws://127.0.0.1:${webPort}/mqtt` };
}

async function setUp() {
  const app = await setUpConnections();
  const open = (
    url: string,
    options: Partial<Settings> = {},
    changes: Partial<RequestContent> = {},
  ) => {
    const base = emptyRequest('mqtt');
    const settings = { ...base.settings, timeoutMs: 3_000 };
    const connection = { ...emptyConnections.mqtt, ...options };
    app.openRequest({ ...base, settings, url, ...changes, connection });
  };
  const connect = async (...input: Parameters<typeof open>) => {
    open(...input);
    await app.settle();
    if (app.status()?.phase !== 'connected') throw new Error(JSON.stringify(app.status()));
  };
  const fail = async (...input: Parameters<typeof open>) => {
    open(...input);
    await app.settle();
    expect(app.status()?.phase).toBe('error');
    return app.status()?.failure;
  };
  return {
    ...{ ...app, open, connect, fail },
    send: (message: Message) => app.manager.send(app.tabId, message),
    subscribe: (...listeners: ListenerOf<'mqtt'>[]) =>
      app.manager.listen(app.tabId, { allEvents: false, listeners }),
    says: (text: string) => until(() => app.log.some(({ preview }) => preview.includes(text))),
    sent: () => app.log.filter(({ kind }) => kind === 'sent'),
  };
}

/** Someone else on the same broker. */
async function other(url: string, options: IClientOptions = {}) {
  const client = connectClient(url, { protocolVersion: 5, reconnectPeriod: 0, ...options });
  onTestFinished(() => void client.end(true));
  await new Promise<void>((resolve, reject) => {
    client.once('connect', () => resolve());
    client.once('error', reject);
  });
  return client;
}

const noFailure = { kind: 'network' };

/** What has to work with every broker. */
function commonTests(startBroker: () => Promise<{ url: string }>) {
  describe.each(['5.0', '3.1.1'] as const)('version %s', (version) => {
    it('publishes and receives with every QoS, and shows what was confirmed', async () => {
      const app = await setUp();
      const listeners = [subscription('home/+/light', { qos: 2, color: 'purple' })];
      await app.connect((await startBroker()).url, { version }, { listeners });
      await app.says('Subscribed to “home/+/light” with QoS 2');
      expect(app.status()?.subscriptions).toEqual([
        { id: listeners[0]?.id, qos: 2, problem: null },
      ]);
      for (const qos of [0, 1, 2] as const) {
        await app.send(publish('home/hall/light', `on ${qos}`, { qos }));
      }
      await until(() => app.received().length === 3);
      await until(() => app.sent().filter((e) => e.tags.includes('confirmed')).length === 2);
      expect(app.sent().map(({ tags }) => tags.join())).toEqual([
        ...['QoS 0', 'QoS 1,confirmed', 'QoS 2,confirmed'],
      ]);
      const got = app
        .received()
        .map(({ preview, tags, event, color }) => [preview, tags[0], event, color]);
      expect(got).toEqual(
        [0, 1, 2].map((qos) => [`on ${qos}`, `QoS ${qos}`, 'home/hall/light', 'purple']),
      );
    });

    it('keeps retained messages, and removes them with an empty one', async () => {
      const app = await setUp();
      await app.connect((await startBroker()).url, { version });
      await app.send(publish('state', 'kept', { retain: true, qos: 1 }));
      await until(() => app.sent()[0]?.tags.includes('confirmed'));
      await app.subscribe(subscription('state'));
      await until(() => app.received().length === 1);
      expect(app.received()[0]).toMatchObject({ preview: 'kept', tags: ['QoS 0', 'retained'] });

      const empty = { ...emptyOutgoing.mqtt.payload, format: 'json', text: '' } as const;
      await app.send(publish('state', '', { retain: true, qos: 1, payload: empty }));
      await until(() => app.received().length === 2);
      await app.subscribe();
      await app.says('Unsubscribed from “state”');
      await app.subscribe(subscription('state'), subscription('mark'));
      await app.says('Subscribed to “mark”');
      await app.send(publish('mark', 'x'));
      await until(() => app.received().length === 3);
      expect(app.received().at(-1)?.event).toBe('mark');
    });

    it('sends the last will only if the connection is lost', async () => {
      const { url } = await startBroker();
      const [watcher, app] = [await setUp(), await setUp()];
      await watcher.connect(url, { version }, { listeners: [subscription('gone')] });
      await watcher.says('Subscribed');
      const will = {
        ...{ ...emptyConnections.mqtt.will, enabled: true, topic: 'gone' },
        payload: { format: 'text', text: 'Ann is gone' },
      } as const;
      await app.connect(url, { version, will });
      app.manager.close(app.tabId, {});
      await app.reach('disconnected');
      // Cut by a client with the same ID, which is no goodbye.
      await app.connect(url, { version, will, clientId: 'twin' });
      await other(url, { clientId: 'twin', protocolVersion: version === '5.0' ? 5 : 4 });
      await app.reach('error');
      expect(app.status()?.failure?.hints.join()).toContain('client');
      await until(() => watcher.received().length === 1);
      expect(watcher.received()[0]?.preview).toBe('Ann is gone');
    });
  });

  it('sends and shows the properties of version 5.0', async () => {
    const app = await setUp();
    await app.connect((await startBroker()).url, {}, { listeners: [subscription('p')] });
    await app.says('Subscribed');
    const properties = {
      ...{ contentType: 'text/plain', responseTopic: 'p/answer', correlationData: 'id-7' },
      ...{
        expirySeconds: 60,
        user: [
          { key: 'a', value: '1' },
          { key: 'a', value: '2' },
        ],
      },
    };
    await app.send(publish('p', 'x', { properties }));
    await until(() => app.received().length === 1);
    expect(app.received()[0]?.facts).toEqual(
      expect.arrayContaining([
        ['Content type', 'text/plain'],
        ['Response topic', 'p/answer'],
        ['Correlation data', 'id-7'],
        ['a', '1'],
        ['a', '2'],
      ]),
    );
    expect(await app.manager.search(app.tabId, 'id-7', 0)).toHaveLength(2);
    await app.send(publish('nobody', 'x', { qos: 1 }));
    await until(() => app.sent().at(-1)?.tags.includes('confirmed'));
  });
}

describe('with Aedes', () => {
  commonTests(() => start());
});

const hasMosquitto = !spawnSync('mosquitto', ['-h']).error;
if (!hasMosquitto) console.log('Mosquitto is not installed, so its tests are skipped.');
describe.skipIf(!hasMosquitto)('with Mosquitto', () => {
  commonTests(async () => {
    const probe = net.createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));
    const config = join(temporaryFolder(), 'mosquitto.conf');
    writeFileSync(config, `listener ${port} 127.0.0.1\nallow_anonymous true\n`);
    const child = spawn('mosquitto', ['-c', config], { stdio: 'ignore' });
    onTestFinished(() => void child.kill());
    const url = `mqtt://127.0.0.1:${port}`;
    const answers = () =>
      new Promise<boolean>((resolve) => {
        const socket = net.connect(port, '127.0.0.1', () => {
          socket.destroy();
          resolve(true);
        });
        socket.on('error', () => resolve(false));
      });
    while (!(await answers())) await new Promise((resolve) => setTimeout(resolve, 50));
    return { url };
  });
});

describe('connecting', () => {
  it('works over WebSocket, with headers and through the proxy', async () => {
    const { webUrl, web } = await start();
    let seen: unknown;
    web.on('upgrade', (request) => (seen = request.headers['x-team']));
    const app = await setUp();
    const proxy = await startProxy();
    const { settings } = app.services;
    const manual = { mode: 'manual', host: '127.0.0.1', port: proxy.port, bypass: '' } as const;
    settings.update({ proxy: { ...settings.get().proxy, ...manual } });
    const listeners = [subscription('a')];
    await app.connect(webUrl, {}, { headers: [newRow('X-Team', 'red')], listeners });
    await app.says('Subscribed');
    await app.send(publish('a', 'x'.repeat(100_000)));
    await until(() => app.received()[0]?.size === 100_000);
    expect(seen).toBe('red');
    expect(proxy.seen).toHaveLength(1);
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
  });

  it('works over TLS, and checks the certificate', async () => {
    const { key, cert } = await makeCertificate({ name: 'Test' });
    const { url } = await start({ tls: { key, cert } });
    const app = await setUp();
    const retry = { enabled: true, maxAttempts: 5 };
    expect(await app.fail(url, { retry })).toMatchObject({ kind: 'tls' });
    const settings = { ...emptyRequest().settings, timeoutMs: 3_000, verifyTls: false };
    await app.connect(url, {}, { settings });
  });

  it('fills in the usual port', async () => {
    const failure = await (await setUp()).fail('mqtt://127.0.0.1');
    expect(failure?.title).toMatch(/127\.0\.0\.1/);
    expect(failure?.detail).toContain('1883');
  });

  it.each(['5.0', '3.1.1'] as const)('signs in with version %s', async (version) => {
    const { url } = await start();
    const app = await setUp();
    const secretId = crypto.randomUUID();
    const auth = { type: 'basic', username: 'ann', password: { text: '', secretId } } as const;
    await app.services.localValues.setSecret(secretId, AUTH_FIELD, 'WRONG-PLANTED');
    const retry = { enabled: true, maxAttempts: 5 };
    const failure = await app.fail(url, { version, retry }, { auth });
    expect(failure?.title).toContain('The user name or password is wrong');
    expect(app.phases).toEqual(['connecting', 'error']);
    expect(JSON.stringify(app.log)).not.toContain('PLANTED');
    await app.services.localValues.setSecret(secretId, AUTH_FIELD, TEST_TOKEN);
    await app.connect(url, { version }, { auth });
    await app.manager.stopAll();
    // Also from the address, where some people have it.
    await app.connect(url.replace('//', `//ann:${TEST_TOKEN}@`), { version });
  });

  it('does not send the password of the project', async () => {
    const seen: unknown[] = [];
    const { url } = await start({
      authenticate: (_client, username, password, done) => {
        seen.push(username, password);
        done(null, true);
      },
    });
    const app = await setUp();
    const { library, localActor } = app.services;
    const auth = {
      type: 'basic',
      username: 'project',
      password: { text: '{{x}}', secretId: null },
    } as const;
    library.updateAuth({ type: 'project', id: app.project.id }, auth, localActor);
    await app.connect(url, {}, { auth: { type: 'inherit' } });
    expect(seen.map(String)).toEqual(['undefined', 'undefined']);
  });

  it('has a client ID for this computer and request, unless the user chose one', async () => {
    const { url, broker } = await start();
    const ids: string[] = [];
    broker.on('client', (client) => ids.push(client.id));
    const [a, b] = [await setUp(), await setUp()];
    await a.connect(url);
    await b.connect(url);
    await a.manager.stopAll();
    await a.connect(url);
    await b.manager.stopAll();
    await b.connect(url, { clientId: ' mine ' });
    expect(ids[0]).toMatch(/^lanpost-[0-9a-f]{12}$/);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[0]);
    expect(ids[3]).toBe('mine');
    expect(b.status()?.info).toContainEqual(['Client ID', 'mine']);
  });

  it('gets what it missed when the session goes on', async () => {
    const { url } = await start();
    const app = await setUp();
    const session = { clean: false, sessionExpirySeconds: 600 };
    const listeners = [subscription('inbox', { qos: 1 })];
    await app.connect(url, session, { listeners });
    await app.says('Subscribed');
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
    const sender = await other(url);
    await sender.publishAsync('inbox', 'while you were away', { qos: 1 });
    await app.connect(url, session, { listeners });
    await until(() => app.received().length === 1);
    expect(app.status()?.info).toContainEqual(['Session', 'continued']);
  });

  it('explains a server that is no broker', async () => {
    const silent = net.createServer((socket) => socket.end());
    const failure = await (await setUp()).fail(`mqtt://127.0.0.1:${await listen(silent)}`);
    expect(failure).toMatchObject(noFailure);
    expect(failure?.title).toContain('closed the connection');
    const deaf = await listen(net.createServer(() => undefined));
    const settings = { ...emptyRequest().settings, timeoutMs: 100 };
    const app = await setUp();
    const late = await app.fail(`mqtt://127.0.0.1:${deaf}`, {}, { settings });
    expect(late?.kind).toBe('timeout');
    expect((await app.fail('http://x'))?.title).toContain('mqtt://');
  });

  it('refuses a last will that cannot be sent', async () => {
    const { url } = await start();
    const will = { ...emptyConnections.mqtt.will, enabled: true, topic: 'a/#' };
    const app = await setUp();
    expect((await app.fail(url, { will }))?.detail).toContain('Wildcards');
    const payload = { format: 'hex', text: 'zz' } as const;
    expect((await app.fail(url, { will: { ...will, topic: 'a', payload } }))?.detail).toContain(
      'hex',
    );
  });
});

describe('subscriptions', () => {
  it('change while connected, and say what the broker made of them', async () => {
    const { url, broker } = await start();
    const app = await setUp();
    const [good, closed, broken] = [
      subscription('a/#', { qos: 1, color: 'green' }),
      subscription('closed/x'),
      subscription('a#'),
    ];
    const off = subscription('off', { enabled: false });
    await app.connect(url, {}, { listeners: [good, closed, broken, off] });
    await app.says('The broker refused the subscription to “closed/x”');
    await until(() => app.status()?.subscriptions.some((s) => s.problem?.includes('allowed')));
    const states = app.status()?.subscriptions;
    expect(states).toMatchObject([
      { id: good.id, qos: 1, problem: null },
      { id: closed.id, qos: null },
      { id: broken.id, qos: null, problem: expect.stringContaining('#') as string },
    ]);
    expect(states).toHaveLength(3);

    // Another QoS, higher and lower.
    for (const qos of [2, 0] as const) {
      await app.subscribe({ ...good, qos });
      await app.says(`Subscribed to “a/#” with QoS ${qos}`);
      await app.send(publish('a/b', `now ${qos}`, { qos: 2 }));
      await until(() => app.received().at(-1)?.preview === `now ${qos}`);
      expect(app.received().at(-1)?.tags[0]).toBe(`QoS ${qos}`);
    }
    // A variable that does not exist yet only stops its own entry.
    await app.subscribe(good, subscription('{{nope}}'));
    await until(() => app.status()?.subscriptions[1]?.problem?.includes('nope'));
    // Quick changes end with the last one.
    void app.subscribe(subscription('x1'));
    void app.subscribe(subscription('x2'));
    await app.subscribe(subscription('x3'));
    await app.says('Subscribed to “x3”');
    await until(() => broker.connectedClients === 1);
    await app.send(publish('x1', 'no'));
    await app.send(publish('x3', 'yes'));
    await until(() => app.received().at(-1)?.event === 'x3');
    expect(app.received().some(({ event }) => event === 'x1')).toBe(false);
  });

  it('come back after reconnecting', async () => {
    const first = await start();
    const app = await setUp();
    const listeners = [subscription('{{room}}/#')];
    const { variables, localActor } = app.services;
    const owner = { projectId: app.project.id, environmentId: null };
    await variables.create(owner, { key: 'room', value: 'hall', isSecret: false }, localActor);
    const retry = { enabled: true, maxAttempts: 100 };
    await app.connect(first.url, { retry }, { listeners });
    await app.says('Subscribed to “hall/#”');
    await first.close();
    await app.reach('reconnecting');
    const second = await createMqttBroker();
    onTestFinished(() => second.close());
    await new Promise<void>((resolve) => second.server.listen(first.port, '127.0.0.1', resolve));
    await app.reach('connected');
    await until(() => app.log.filter((e) => e.preview.startsWith('Subscribed')).length === 2);
    await app.send(publish('{{room}}/x', '{{room}}'));
    await until(() => app.received()[0]?.preview === 'hall');
  });
});

describe('messages', () => {
  it('can be binary, a file or JSON, and hide secrets', async () => {
    const app = await setUp();
    const { variables, localActor } = app.services;
    const owner = { projectId: app.project.id, environmentId: null };
    await variables.create(owner, { key: 'key', value: 'PLANTED', isSecret: true }, localActor);
    await app.connect((await start()).url, {}, { listeners: [subscription('m')] });
    await app.says('Subscribed');
    await app.send(publish('m', '', { payload: { format: 'hex', text: '00 ff' } }));
    await until(() => app.received()[0]?.isBinary);
    await app.send(publish('m', '', { payload: { format: 'json', text: '{"k": "{{key}}"}' } }));
    await until(() => app.received().length === 2);
    expect(app.sent()[1]?.preview).not.toContain('PLANTED');
    expect(app.received()[1]?.preview).toContain('PLANTED');
    const user = [{ key: 'token', value: '{{key}}' }];
    const properties = { ...emptyOutgoing.mqtt.properties, user };
    await app.send(publish('m', 'x', { properties }));
    await until(() => app.sent().length === 3);
    expect(JSON.stringify(app.sent()[2]?.facts)).not.toContain('PLANTED');

    const path = join(temporaryFolder(), 'log.json');
    await app.manager.exportLog(app.tabId, path);
    const lines = JSON.parse(readFileSync(path, 'utf8')) as { event?: string }[];
    expect(lines.filter(({ event }) => event === 'm').length).toBeGreaterThan(3);
  });

  it('are refused with a reason if the topic is wrong or not allowed', async () => {
    const app = await setUp();
    await app.connect((await start()).url);
    await expect(app.send(publish('a/+', 'x'))).rejects.toThrow('Wildcards');
    await expect(app.send(publish(' ', 'x'))).rejects.toThrow('Enter a topic');
    await app.send(publish('closed/x', 'x', { qos: 1 }));
    await app.says('The broker refused the message to “closed/x”. This is not allowed');
    expect(app.sent()[0]?.tags).toEqual(['QoS 1', 'refused']);
    expect(app.log.at(-1)?.replyTo).toBe(app.sent()[0]?.seq);
  });

  it('keeps no last will or messages in the history', async () => {
    const app = await setUp();
    const will = {
      ...{ ...emptyConnections.mqtt.will, enabled: true, topic: 'w' },
      payload: { format: 'text', text: 'WILL-TEXT' },
    } as const;
    await app.connect((await start()).url, { will });
    await app.manager.stopAll();
    const [entry] = app.history();
    expect(entry).toMatchObject({ type: 'mqtt', method: 'MQ', error: null });
    expect(JSON.stringify(app.services.history.get(entry?.id ?? ''))).not.toContain('WILL-TEXT');
  });
});

it('ends in time when a confirmation never comes', async () => {
  const { url } = await start({
    authorizePublish: () => undefined,
  });
  const app = await setUp();
  await app.connect(url);
  await app.send(publish('a', 'x', { qos: 1 }));
  const started = performance.now();
  await app.manager.stopAll();
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(app.log.some((e) => e.preview === 'One message was never confirmed')).toBe(true);
});
