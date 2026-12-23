import { readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import { createNetwork } from '../../src/main/http/network.ts';
import { OAuthService } from '../../src/main/http/oauth.ts';
import { ConnectionManager } from '../../src/main/realtime/manager.ts';
import { createServices } from '../../src/main/services/index.ts';
import type { AppEvent } from '../../src/shared/ipc.ts';
import type { ConnectionStatus, LogEntry, Phase } from '../../src/shared/realtime/connection.ts';
import {
  emptyConnections,
  type ConnectionOf,
  type Payload,
} from '../../src/shared/realtime/request.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import { createWebSocketServer, TEST_TOKEN } from '../servers/websocket.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';
import { listen, makeCertificate, startProxy } from './httpServers.ts';

type ConnectionEvent = Extract<AppEvent, { type: 'connection' }>;

const until = async (isDone: () => unknown, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!isDone()) {
    if (Date.now() > end) throw new Error('This did not happen in time.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

async function setUp() {
  const services = createServices(temporaryDatabase(), fakeEncryptor);
  const network = createNetwork(
    services.settings,
    services.localValues,
    () => Promise.resolve('DIRECT'),
    'Test/1',
  );
  const oauth = new OAuthService({
    ...{ services, network, openBrowser: () => Promise.resolve() },
    bodies: new BodyStore(join(temporaryFolder(), 'bodies')),
  });
  const manager = new ConnectionManager(
    { services, network, oauth },
    { batchMs: 5, retryMs: [20, 40], stableMs: 500 },
  );
  onTestFinished(() => manager.stopAll());
  const tabId = crypto.randomUUID();
  const events: ConnectionEvent[] = [];
  const phases: Phase[] = [];
  const log: LogEntry[] = [];
  let status: ConnectionStatus | undefined;
  services.events.subscribe((event) => {
    if (event.type !== 'connection') return;
    events.push(event);
    log.push(...event.added);
    status = event.status;
    if (phases.at(-1) !== event.status.phase) phases.push(event.status.phase);
  });
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  const project = services.library.createProject(workspaceId, 'Live', services.localActor);
  const place = { workspaceId, requestId: null, projectId: project.id };
  const open = (
    url: string,
    changes: Partial<RequestContent> = {},
    options: Partial<ConnectionOf<'websocket'>> = {},
  ) => {
    const connection = { ...emptyConnections.websocket, ...options };
    const base = emptyRequest('websocket');
    const settings = { ...base.settings, timeoutMs: 3_000 };
    manager.open({ tabId, ...place, request: { ...base, settings, url, ...changes, connection } });
  };
  const reach = (phase: Phase) => until(() => status?.phase === phase);
  const connect = async (...input: Parameters<typeof open>) => {
    open(...input);
    await until(() => status && !['connecting', 'disconnected'].includes(status.phase));
    if (status?.phase !== 'connected') throw new Error(JSON.stringify(status));
  };
  const send = (payload: Payload) => manager.send(tabId, { type: 'websocket', payload });
  const text = (seq: number) => Buffer.from(manager.message(tabId, seq).data).toString();
  const received = () => log.filter((entry) => entry.kind === 'received');
  return {
    ...{ services, manager, tabId, events, phases, log, project, workspaceId },
    ...{ open, reach, connect, send, text, received },
    status: () => status,
    history: () => services.history.list(workspaceId, ''),
  };
}

const startServer = async () => `ws://127.0.0.1:${await listen(createWebSocketServer())}`;

describe('messages', () => {
  it('go both ways, as text and as binary data', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`);
    await app.send({ format: 'text', text: 'héllo' });
    await app.send({ format: 'json', text: '{"a": 1}' });
    await app.send({ format: 'base64', text: 'AP8=' });
    await app.send({ format: 'hex', text: '00 ff 10' });
    await until(() => app.received().length === 4);
    const [first, second, third, fourth] = app.received();
    expect(first).toMatchObject({ preview: 'héllo', isBinary: false, size: 6 });
    expect(second).toMatchObject({ preview: '{"a": 1}' });
    expect(third).toMatchObject({ preview: '00 ff', isBinary: true, size: 2 });
    expect(fourth).toMatchObject({ preview: '00 ff 10', isBinary: true, size: 3 });
    expect(app.log.filter((entry) => entry.kind === 'sent')).toHaveLength(4);
  });

  it('can be the contents of a file', async () => {
    const app = await setUp();
    const path = join(temporaryFolder(), 'data.bin');
    writeFileSync(path, Buffer.from([1, 2, 3]));
    const file = { fileId: crypto.randomUUID(), fileName: 'data.bin' };
    await app.connect(`${await startServer()}/echo`);
    await expect(app.send({ format: 'file', file })).rejects.toThrow('was not found');
    app.services.localValues.setFilePath(file.fileId, path);
    await app.send({ format: 'file', file });
    await until(() => app.received().length === 1);
    expect(app.received()[0]).toMatchObject({ preview: '01 02 03', isBinary: true });
  });

  it('are refused if they do not fit their format', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`);
    await expect(app.send({ format: 'json', text: '{a}' })).rejects.toThrow('not valid JSON');
    await expect(app.send({ format: 'hex', text: 'abc' })).rejects.toThrow('not valid hex');
    await expect(app.send({ format: 'base64', text: '!' })).rejects.toThrow('not valid Base64');
    expect(app.log.filter((entry) => entry.kind === 'sent')).toEqual([]);
  });

  it('use variables with the value they have when sending, and hide secrets in the log', async () => {
    const app = await setUp();
    const { variables, localActor } = app.services;
    const owner = { projectId: app.project.id, environmentId: null };
    const add = (key: string, value: string, isSecret: boolean) =>
      variables.create(owner, { key, value, isSecret }, localActor);
    await add('path', 'echo', false);
    const name = await add('name', 'Ann', false);
    await add('token', 'hunter2-secret', true);
    await app.connect(`${await startServer()}/{{path}}`);
    await app.send({ format: 'text', text: 'hi {{name}}' });
    variables.update(name.id, { value: 'Bob' }, localActor);
    await app.send({ format: 'text', text: 'hi {{name}} {{token}}' });
    await until(() => app.received().length === 2);
    expect(app.received().map((entry) => entry.preview)).toEqual([
      'hi Ann',
      'hi Bob hunter2-secret',
    ]);
    const sent = app.log.filter((entry) => entry.kind === 'sent').at(-1);
    expect(sent?.preview).not.toContain('hunter2');
    expect(app.text(sent?.seq ?? 0)).not.toContain('hunter2');
  });

  it('cannot be sent without a connection', async () => {
    const app = await setUp();
    await expect((async () => app.send({ format: 'text', text: 'x' }))()).rejects.toThrow(
      'Connect first',
    );
  });
});

describe('the handshake', () => {
  it('sends headers, params, auth and subprotocols, and shows the answer', async () => {
    const app = await setUp();
    await app
      .connect(
        `${await startServer()}/headers?room=1`,
        {
          headers: [newRow('X-Team', 'blue')],
          auth: { type: 'basic', username: 'ann', password: { text: '{{none}}', secretId: null } },
        },
        { subprotocols: 'chat.v1, chat.v2' },
      )
      .catch((error: unknown) => {
        // The missing variable is explained before anything is sent.
        expect(String(error)).toContain('none');
      });
    await app.connect(
      `${await startServer()}/headers?room=1`,
      {
        headers: [newRow('X-Team', 'blue')],
        auth: { type: 'bearer', token: { text: 'abc', secretId: null } },
      },
      { subprotocols: 'chat.v1, chat.v2' },
    );
    await until(() => app.received().length === 1);
    const answer = JSON.parse(app.text(app.received()[0]?.seq ?? 0)) as {
      url: string;
      headers: Record<string, string>;
    };
    expect(answer.url).toBe('/headers?room=1');
    expect(answer.headers).toMatchObject({
      'x-team': 'blue',
      authorization: 'Bearer abc',
      'user-agent': 'Test/1',
      'sec-websocket-protocol': 'chat.v1,chat.v2',
    });
    expect(app.status()?.info).toEqual([['Subprotocol', 'chat.v2']]);
    const connected = app.log.find((entry) => entry.preview.startsWith('Connected'));
    expect(app.text(connected?.seq ?? 0)).toMatch(/^101 .*[^]*X-Test: welcome/);
  });

  it('keeps cookies for the next one', async () => {
    const app = await setUp();
    const url = await startServer();
    await app.connect(`${url}/echo`);
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
    await app.connect(`${url}/headers`);
    await until(() => app.received().length === 1);
    expect(app.text(app.received()[0]?.seq ?? 0)).toContain('"cookie":"ws=1"');
  });

  it('that is refused shows the status and body, and is not tried again', async () => {
    const app = await setUp();
    app.open(`${await startServer()}/private`, {}, { retry: { enabled: true, maxAttempts: 5 } });
    await app.reach('error');
    expect(app.status()?.failure).toMatchObject({
      title: 'The server did not open a WebSocket. It answered 401 Unauthorized.',
      detail: '{"error":"a token is needed"}',
    });
    const event = app.log.find((entry) => entry.isError);
    expect(app.text(event?.seq ?? 0)).toMatch(/^401 Unauthorized\n[^]*X-Test: refused[^]*needed/);
    expect(app.phases).not.toContain('reconnecting');
    expect(app.history()).toMatchObject([
      { type: 'websocket', method: 'WS', error: expect.stringContaining('401') as string },
    ]);
  });

  it('works with a token, and explains other problems', async () => {
    const app = await setUp();
    const url = await startServer();
    await app.connect(`${url}/private`, {
      auth: { type: 'bearer', token: { text: TEST_TOKEN, secretId: null } },
    });
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
    const failWith = async (...input: Parameters<typeof app.open>) => {
      app.open(...input);
      await app.reach('error');
      return app.status()?.failure;
    };
    expect(await failWith(`${url}/echo`, {}, { subprotocols: 'none.v1' })).toMatchObject({
      hints: [expect.stringContaining('subprotocols') as string],
    });
    expect(
      await failWith(`${url}/echo`, { headers: [newRow('Sec-WebSocket-Protocol', 'x')] }),
    ).toMatchObject({ kind: 'input' });
    expect(await failWith(`${url}/echo`, {}, { subprotocols: 'a b' })).toMatchObject({
      title: '“a b” is not a valid subprotocol.',
    });
    expect(await failWith('ws://127.0.0.1:1/')).toMatchObject({ kind: 'refused' });
  });

  it('stops after the timeout, or when it is cancelled', async () => {
    const app = await setUp();
    const url = `${await startServer()}/silent`;
    const settings = { ...emptyRequest().settings, timeoutMs: 100 };
    app.open(url, { settings });
    await app.reach('error');
    expect(app.status()?.failure?.kind).toBe('timeout');
    app.open(url);
    await app.reach('connecting');
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
    expect(app.log.at(-1)?.preview).toBe('Connecting was cancelled.');
  });
});

describe('TLS and proxies', () => {
  const startSecure = async () => {
    const issuer = await makeCertificate({ name: 'Test CA' });
    const { cert, key } = await makeCertificate({ name: 'localhost', issuer });
    return `wss://localhost:${await listen(createWebSocketServer({ cert, key }))}`;
  };

  it('refuses a certificate that is not trusted, unless told otherwise', async () => {
    const app = await setUp();
    const url = `${await startSecure()}/echo`;
    app.open(url, {}, { retry: { enabled: true, maxAttempts: 3 } });
    await app.reach('error');
    expect(app.status()?.failure?.kind).toBe('tls');
    expect(app.phases).not.toContain('reconnecting');
    const settings = { ...emptyRequest().settings, verifyTls: false };
    await app.connect(url, { settings });
    await app.send({ format: 'text', text: 'secure' });
    await until(() => app.received().length === 1);
  });

  it('goes through the proxy with a tunnel, also without TLS', async () => {
    const app = await setUp();
    const proxy = await startProxy();
    const { settings } = app.services;
    settings.update({
      proxy: {
        ...settings.get().proxy,
        mode: 'manual',
        host: '127.0.0.1',
        port: proxy.port,
        bypass: '',
      },
    });
    const url = await startServer();
    await app.connect(`${url}/echo`);
    expect(proxy.seen).toEqual([`CONNECT ${url.slice(5)}`]);
    expect(
      app.log.some((e) => e.preview.includes(`through the proxy http://127.0.0.1:${proxy.port}`)),
    ).toBe(true);
  });
});

describe('the end of a connection', () => {
  it('sends the code and reason of the user', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`);
    expect(() => app.manager.close(app.tabId, { code: 1006 })).toThrow('3000 to 4999');
    expect(() => app.manager.close(app.tabId, { reason: 'é'.repeat(100) })).toThrow('123 bytes');
    app.manager.close(app.tabId, { code: 4002, reason: 'Done' });
    await app.reach('disconnected');
    expect(app.phases).toEqual(['connecting', 'connected', 'disconnecting', 'disconnected']);
    expect(app.log.at(-1)).toMatchObject({
      preview: 'Closed with code 4002: Done',
      isError: false,
    });
    expect(app.history()).toMatchObject([{ error: null, method: 'WS' }]);
  });

  it('shows the code of the server with its meaning', async () => {
    const app = await setUp();
    app.open(`${await startServer()}/close?code=1008&reason=Rules`);
    await app.reach('error');
    expect(app.status()?.failure?.title).toContain('1008');
    expect(app.text(app.log.at(-1)?.seq ?? 0)).toMatch(/Meaning: .*rule[^]*Reason: Rules/);
  });

  it('that was not wanted is followed by another try, up to the limit', async () => {
    const app = await setUp();
    app.open(
      `${await startServer()}/drop?after=0`,
      {},
      { retry: { enabled: true, maxAttempts: 2 } },
    );
    await app.reach('error');
    expect(app.log.filter((e) => e.preview.startsWith('Connected'))).toHaveLength(3);
    expect(app.log.at(-1)?.preview).toBe('Gave up after 2 attempts.');
  });

  it('connects again once the server is back', async () => {
    const app = await setUp();
    const server = createWebSocketServer();
    const port = await listen(server);
    const sockets: net.Socket[] = [];
    server.on('upgrade', (_request, socket: net.Socket) => sockets.push(socket));
    await app.connect(
      `ws://127.0.0.1:${port}/echo`,
      {},
      { retry: { enabled: true, maxAttempts: 100 } },
    );
    server.close();
    for (const socket of sockets) socket.destroy();
    await app.reach('reconnecting');
    await until(() => (app.status()?.retry?.attempt ?? 0) >= 2);
    server.listen(port, '127.0.0.1');
    await app.reach('connected');
    await app.send({ format: 'text', text: 'back' });
    await until(() => app.received().length === 1);
  });

  it('can be asked for while waiting to try again', async () => {
    const app = await setUp();
    app.open('ws://127.0.0.1:1/', {}, { retry: { enabled: true, maxAttempts: 100 } });
    await app.reach('reconnecting');
    app.manager.close(app.tabId, {});
    await until(() => app.status()?.phase === 'disconnected');
    const count = app.log.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(app.log).toHaveLength(count);
  });

  it('comes when the server sends too much, or stops answering pings', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`, {}, { maxMessageMb: 1 });
    await app.send({ format: 'text', text: 'x'.repeat(1_100_000) });
    await app.reach('error');
    expect(app.status()?.failure?.title).toContain('larger than 1 MB');

    let sockets: net.Socket[] = [];
    const server = createWebSocketServer();
    server.on('upgrade', (_request, socket: net.Socket) => sockets.push(socket));
    await app.connect(`ws://127.0.0.1:${await listen(server)}/echo`, {}, { pingSeconds: 1 });
    for (const socket of sockets) socket.pause();
    await app.reach('error');
    expect(app.status()?.failure?.title).toBe('The server stopped answering.');
    sockets = [];
  });

  it('is a clean goodbye when the app quits', async () => {
    const app = await setUp();
    const server = createWebSocketServer();
    await app.connect(`ws://127.0.0.1:${await listen(server)}/echo`);
    await app.manager.stopAll();
    expect(app.log.at(-1)?.preview).toBe('Closed with code 1000');
    expect(app.history()).toHaveLength(1);
    expect(app.manager.list()).toEqual([]);
  });
});

describe('the log', () => {
  it('keeps the newest messages, and says how many are gone', async () => {
    const app = await setUp();
    app.services.settings.update({ messageLimit: 100 });
    await app.connect(`${await startServer()}/feed?rate=5000&seconds=1`);
    await until(() => app.received().at(-1)?.preview.includes('"n":5000'), 4_000);
    const [{ entries, dropped } = { entries: [], dropped: 0 }] = app.manager.list();
    expect(entries).toHaveLength(100);
    expect(dropped).toBe(4901);
    expect(entries.at(-1)?.preview).toContain('"n":5000');
    // Together, not one by one.
    expect(app.events.length).toBeLessThan(1000);
    app.manager.clear(app.tabId);
    expect(app.manager.list()[0]).toMatchObject({ entries: [], dropped: 0 });
    await app.send({ format: 'text', text: 'after' });
    await until(() => app.manager.list()[0]?.entries.length === 2);
  });

  it('is searched in full, saved and exported', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`);
    const long = `${'x'.repeat(5000)} Needle`;
    await app.send({ format: 'text', text: long });
    await app.send({ format: 'hex', text: 'ff00' });
    await until(() => app.received().length === 2);
    const [found, binary] = app.received();
    expect(await app.manager.search(app.tabId, 'needle', 0)).toContain(found?.seq);
    expect(await app.manager.search(app.tabId, 'needle', 1e9)).toEqual([]);
    const folder = temporaryFolder();
    await app.manager.saveMessage(app.tabId, binary?.seq ?? 0, join(folder, 'm'));
    expect([...readFileSync(join(folder, 'm'))]).toEqual([255, 0]);
    await app.manager.exportLog(app.tabId, join(folder, 'log.json'));
    const exported = JSON.parse(readFileSync(join(folder, 'log.json'), 'utf8')) as object[];
    expect(exported).toContainEqual(expect.objectContaining({ type: 'received', data: long }));
    expect(exported).toContainEqual(
      expect.objectContaining({ type: 'received', encoding: 'base64', data: '/wA=' }),
    );
    expect(exported[0]).toMatchObject({ type: 'event' });
  });

  it('is gone with its tab, which also ends the connection', async () => {
    const app = await setUp();
    await app.connect(`${await startServer()}/echo`);
    app.manager.release(app.tabId);
    await until(() => app.history().length === 1);
    expect(app.manager.list()).toEqual([]);
    // History has the connection, but no messages.
    const entry = app.services.history.get(app.history()[0]?.id ?? '');
    expect(entry.request.messages).toEqual([]);
  });
});
