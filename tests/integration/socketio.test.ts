import { readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import {
  emptyConnections,
  type ConnectionOf,
  type Listener,
  type Outgoing,
  type Payload,
} from '../../src/shared/realtime/request.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import { createSocketIOServer } from '../servers/socketio.ts';
import { TEST_TOKEN } from '../servers/websocket.ts';
import { setUpConnections, until } from './connectionHelpers.ts';
import { temporaryFolder } from './helpers.ts';
import { listen, makeCertificate, startProxy } from './httpServers.ts';

type Settings = ConnectionOf<'socketio'>;

const json = (value: unknown): Payload => ({ format: 'json', text: JSON.stringify(value) });
const text = (value: string): Payload => ({ format: 'text', text: value });
const emit = (event: string, args: Payload[] = [], ackSeconds?: number): Outgoing => ({
  ...{ type: 'socketio', event, args },
  ack: { enabled: ackSeconds !== undefined, timeoutSeconds: ackSeconds ?? 5 },
});
const named = (event: string, enabled = true): Listener => ({
  ...{ type: 'socketio', id: crypto.randomUUID(), event, enabled },
});

async function start(...input: Parameters<typeof createSocketIOServer>) {
  const { server, io } = createSocketIOServer(...input);
  onTestFinished(() => void io.close());
  const port = await listen(server);
  return { io, port, url: `${input[1]?.tls ? 'https' : 'http'}://127.0.0.1:${port}` };
}

async function setUp() {
  const app = await setUpConnections();
  const open = (
    url: string,
    options: Partial<Settings> = {},
    changes: Partial<RequestContent> = {},
  ) => {
    const base = emptyRequest('socketio');
    const settings = { ...base.settings, timeoutMs: 3_000 };
    const connection = { ...emptyConnections.socketio, ...options };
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
  const send = (message: Outgoing) => app.manager.send(app.tabId, message);
  const got = (event: string) => app.received().filter((entry) => entry.event === event);
  /** What the server saw when we connected. */
  const news = async () => {
    await until(() => got('news').length > 0);
    return JSON.parse(app.text(got('news').at(-1)?.seq ?? 0)) as {
      [key in 'auth' | 'query' | 'headers']: Record<string, string>;
    } & { version: string; namespace: string };
  };
  return { ...app, open, connect, fail, send, got, news };
}

const retryOnce = { retry: { enabled: true, maxAttempts: 5 } };

describe.each(['v4', 'v3', 'v2'] as const)('client %s', (version) => {
  const serverVersion = version === 'v2' ? 'v2' : 'v4';

  it('sends and receives arguments of every kind, and links acknowledgements', async () => {
    const app = await setUp();
    await app.connect((await start(serverVersion)).url, { version });
    expect((await app.news()).version).toBe(serverVersion);
    expect(app.status()?.info).toContainEqual(['Socket ID', expect.any(String)]);

    await app.send(emit('echo', [text('héllo')], 5));
    await until(() => app.got('echo').length === 2);
    const sent = app.log.find((entry) => entry.kind === 'sent');
    expect(sent).toMatchObject({ event: 'echo', preview: 'héllo', replyTo: null });
    const ack = app.got('echo').find((entry) => entry.replyTo !== null);
    expect(ack).toMatchObject({ replyTo: sent?.seq, preview: '["got it",1]' });
    expect(ack?.tags).toEqual(['acknowledgement', '2 arguments']);

    await app.send(emit('echo', [{ format: 'hex', text: '00 ff' }]));
    await app.send(emit('echo', [json({ a: [1, null] }), { format: 'base64', text: 'AP8=' }]));
    await app.send(emit('echo'));
    await until(() => app.got('echo').length === 5);
    const [binary, mixed, nothing] = app.got('echo').slice(2);
    expect(binary).toMatchObject({ isBinary: true, preview: '00 ff' });
    expect(JSON.parse(app.text(mixed?.seq ?? 0))).toEqual([{ a: [1, null] }, { base64: 'AP8=' }]);
    expect(nothing).toMatchObject({ size: 0, preview: '' });
  });

  it('works with each choice of transports, and shows an upgrade', async () => {
    const { url } = await start(serverVersion);
    for (const transports of ['polling', 'websocket'] as const) {
      const app = await setUp();
      await app.connect(url, { version, transports });
      const name = transports === 'polling' ? 'Polling' : 'WebSocket';
      expect(app.status()?.info).toContainEqual(['Transport', name]);
      await app.send(emit('echo', [text('x')]));
      await until(() => app.got('echo').length === 1);
    }
    const app = await setUp();
    await app.connect(url, { version });
    await until(() => app.status()?.info.some(([, value]) => value === 'WebSocket'));
  });

  it('connects to a namespace, and explains one that is missing or closed', async () => {
    const { url } = await start(serverVersion);
    const app = await setUp();
    await app.connect(url, { version, namespace: 'admin' });
    expect((await app.news()).namespace).toBe('/admin');
    expect(app.status()?.info).toContainEqual(['Namespace', '/admin']);

    const other = await setUp();
    await other.connect(`${url}/admin`, { version });
    expect((await other.news()).namespace).toBe('/admin');

    const lost = await (await setUp()).fail(url, { version, namespace: '/nope', ...retryOnce });
    expect(lost?.title).toContain('does not have this namespace');

    const refused = await setUp();
    const failure = await refused.fail(url, { version, namespace: '/private', ...retryOnce });
    // Version 2 sends the data or the message, not both.
    const reason = version === 'v2' ? '.' : ': not allowed';
    expect(failure?.title).toBe(`The server refused the connection${reason}`);
    expect(failure?.detail).toContain('NO_TOKEN');
    // Trying again would only fail again.
    expect(refused.phases).toEqual(['connecting', 'error']);
  });

  it('shows only chosen events, and changes the choice while connected', async () => {
    const app = await setUp();
    const listeners = [named('question'), named('news', false)];
    await app.connect(
      (await start(serverVersion)).url,
      { version, allEvents: false },
      { listeners },
    );
    await app.send(emit('echo', [text('hidden')]));
    await app.send(emit('ask'));
    await until(() => app.received().length === 1);
    expect(app.received()[0]).toMatchObject({ event: 'question', preview: 'Are you there?' });
    expect(app.received()[0]?.tags).toContain('asks for a reply');

    await app.manager.listen(app.tabId, { allEvents: false, listeners: [named('echo')] });
    await app.send(emit('echo', [text('shown')]));
    await until(() => app.received().length === 2);
    await app.manager.listen(app.tabId, { allEvents: true, listeners: [] });
    await app.send(emit('ask'));
    await until(() => app.received().length === 3);
  });

  it('says when an acknowledgement does not come, or comes late', async () => {
    const app = await setUp();
    await app.connect((await start(serverVersion)).url, { version });
    await app.send(emit('slow', [], 1));
    await until(() => app.log.some((entry) => entry.isError));
    const sent = app.log.find((entry) => entry.kind === 'sent')?.seq;
    expect(app.log.find((entry) => entry.isError)).toMatchObject({
      preview: '“slow” was not acknowledged within 1 s',
      replyTo: sent,
    });
    await until(() => app.got('slow').length === 1);
    expect(app.got('slow')[0]).toMatchObject({ tags: ['late acknowledgement'], preview: 'sorry' });
    await app.send(emit('silent', [], 60));
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
    expect(app.log.some(({ preview }) => preview === 'One message was never acknowledged')).toBe(
      true,
    );
  });

  it('ends when asked, by either side, and leaves no one behind', async () => {
    const { url, io } = await start(serverVersion);
    const app = await setUp();
    await app.connect(url, { version, ...retryOnce });
    await app.send(emit('leave'));
    await app.reach('disconnected');
    expect(app.log.at(-1)?.preview).toBe('The server disconnected this client');

    await app.connect(url, { version });
    await app.manager.stopAll();
    const { engine } = io as unknown as { engine: { clientsCount: number } };
    await until(() => engine.clientsCount === 0, 2_000);
    expect(app.history()).toHaveLength(2);
    expect(app.history()[0]).toMatchObject({ type: 'socketio', method: 'IO', error: null });
  });

  it('comes back after the server was gone', async () => {
    const first = await start(serverVersion);
    const app = await setUp();
    const retry = { enabled: true, maxAttempts: 100 };
    await app.connect(first.url, { version, retry });
    first.io.close();
    await app.reach('reconnecting');
    const { server, io } = createSocketIOServer(serverVersion);
    onTestFinished(() => void io.close());
    await new Promise<void>((resolve) => server.listen(first.port, '127.0.0.1', resolve));
    await app.reach('connected');
    await app.send(emit('echo', [text('again')]));
    await until(() => app.got('echo').length === 1);
  });

  it('checks the certificate, and goes through the proxy', async () => {
    const { key, cert } = await makeCertificate({ name: 'Test' });
    const secure = await start(serverVersion, { tls: { key, cert } });
    const app = await setUp();
    const failure = await app.fail(secure.url, { version, ...retryOnce });
    expect(failure?.kind).toBe('tls');
    const settings = { ...emptyRequest().settings, timeoutMs: 3_000, verifyTls: false };
    await app.connect(secure.url, { version }, { settings });

    const { url } = await start(serverVersion);
    const proxy = await startProxy();
    const via = await setUp();
    const { settings: all } = via.services;
    const manual = { mode: 'manual', host: '127.0.0.1', port: proxy.port, bypass: '' } as const;
    all.update({ proxy: { ...all.get().proxy, ...manual } });
    await via.connect(url, { version });
    expect(via.log[0]?.preview).toContain('through the proxy');
    expect(proxy.seen.length).toBeGreaterThan(0);
  });
});

describe('the handshake', () => {
  it('sends params, headers, auth, cookies and the auth payload, and hides secrets', async () => {
    const app = await setUp();
    const { variables, localValues, localActor, cookies } = app.services;
    const owner = { projectId: app.project.id, environmentId: null };
    await variables.create(owner, { key: 'quote', value: 'a"b', isSecret: false }, localActor);
    const { url } = await start('v4');
    await cookies.store(app.workspaceId, `${url}/`, ['visit=7; Path=/']);
    const secretId = crypto.randomUUID();
    const typed = `{"token": "${TEST_TOKEN}", "name": "{{quote}}"}`;
    await localValues.setSecret(secretId, AUTH_FIELD, typed);
    const authPayload = { text: '{"token": "", "name": "{{quote}}"}', secretId };
    await app.connect(
      `${url}?room=blue`,
      { namespace: '/private', authPayload },
      {
        headers: [newRow('X-Team', 'red')],
        auth: { type: 'bearer', token: { text: '{{quote}}', secretId: null } },
      },
    );
    const { auth, query, headers } = await app.news();
    expect(auth).toEqual({ token: TEST_TOKEN, name: 'a"b' });
    expect(query).toMatchObject({ room: 'blue' });
    expect(headers).toMatchObject({
      ...{
        'x-team': 'red',
        authorization: 'Bearer a"b',
        cookie: 'visit=7',
        'user-agent': 'Test/1',
      },
    });
    await app.send(emit('echo', [text(`it is ${TEST_TOKEN}`)]));
    const events = app.log.filter((entry) => entry.kind === 'system');
    expect(events.map(({ seq }) => app.text(seq)).join()).not.toContain(TEST_TOKEN);
  });

  it('keeps a cookie that the server uses to find the right machine', async () => {
    const inner = createSocketIOServer('v4', { options: { cookie: { name: 'node', path: '/' } } });
    onTestFinished(() => void inner.io.close());
    const seen: (string | undefined)[] = [];
    inner.server.prependListener('request', (request: http.IncomingMessage) => {
      seen.push(request.headers.cookie);
    });
    const url = `http://127.0.0.1:${await listen(inner.server)}`;
    const app = await setUp();
    await app.connect(url, { transports: 'polling' });
    expect(seen[0]).toBeUndefined();
    expect(seen.slice(1).every((cookie) => cookie?.startsWith('node='))).toBe(true);
    expect(await app.services.cookies.list(app.workspaceId)).toHaveLength(1);
  });

  it('says so if this computer does not have the auth payload, or it is no object', async () => {
    const { url } = await start('v4');
    const authPayload = { text: '{"token": ""}', secretId: crypto.randomUUID() };
    const app = await setUp();
    expect((await app.fail(url, { authPayload }))?.title).toContain(
      'does not have the auth payload',
    );
    await app.services.localValues.setSecret(authPayload.secretId, AUTH_FIELD, '["PLANTED"]');
    const failure = await app.fail(url, { authPayload });
    expect(failure?.title).toContain('not a JSON object');
    expect(JSON.stringify(app.log)).not.toContain('PLANTED');
  });

  it.each([
    ['ftp://x', {}, 'starts with “ftp://”'],
    ['http://h/a', { namespace: '/b' }, 'different namespaces'],
    ['http://h', { path: 'a b' }, 'not a valid handshake path'],
    ['http://h?EIO=3', {}, 'uses the param “EIO” itself'],
    ['http://h?a=1&a=2', {}, 'there twice'],
    [`http://${'a.'.repeat(200)}b`, {}, 'too long'],
  ])('refuses %s with %o', async (url, options, title) => {
    expect((await (await setUp()).fail(url, options))?.title).toContain(title);
  });
});

describe('problems', () => {
  it.each(['v4', 'v3'] as const)(
    'suggests version 2 when %s meets an old server',
    async (version) => {
      const { url } = await start('v2');
      for (const transports of ['both', 'polling', 'websocket'] as const) {
        const failure = await (await setUp()).fail(url, { version, transports, ...retryOnce });
        expect(failure?.title).toContain('uses Socket.IO version 2');
      }
    },
  );

  it('suggests version 4 when version 2 meets a new server', async () => {
    const { url } = await start('v4');
    const failure = await (await setUp()).fail(url, { version: 'v2', ...retryOnce });
    expect(failure?.hints[0]).toContain('Choose version 4');
    const direct = await (await setUp()).fail(url, { version: 'v2', transports: 'websocket' });
    expect(direct?.hints.join()).toContain('version');
  });

  it('shows the data that the server sends with a refusal', async () => {
    const app = await setUp();
    const { url } = await start('v4');
    const failure = await app.fail(url, { namespace: '/private' });
    expect(failure?.detail).toContain('NO_TOKEN');
    expect(app.text(app.log.at(-1)?.seq ?? 0)).toContain('"hint": "send a token"');
  });

  it('shows the answer of a server that is something else', async () => {
    const answer = (status: number, body: string) =>
      listen(http.createServer((_request, response) => response.writeHead(status).end(body)));
    const app = await setUp();
    const missing = await app.fail(`http://127.0.0.1:${await answer(404, 'nothing here')}`);
    expect(missing).toMatchObject({ detail: 'nothing here' });
    expect(missing?.title).toContain('404');
    expect(missing?.hints[0]).toContain('/socket.io');
    const page = await app.fail(`http://127.0.0.1:${await answer(200, '<html>')}`);
    expect(page?.title).toBe('No Socket.IO server answered at this address.');
    const refused = await app.fail('http://127.0.0.1:1');
    expect(refused?.title).toContain('refused');
  });

  it('gives up in time, and can be cancelled', async () => {
    const port = await listen(http.createServer(() => undefined));
    const app = await setUp();
    const settings = { ...emptyRequest().settings, timeoutMs: 100 };
    expect((await app.fail(`http://127.0.0.1:${port}`, {}, { settings }))?.kind).toBe('timeout');
    app.open(`http://127.0.0.1:${port}`);
    app.manager.close(app.tabId, {});
    await app.reach('disconnected');
  });

  it('refuses events that cannot be sent', async () => {
    const app = await setUp();
    await app.connect((await start('v4')).url);
    await expect(app.send(emit(' '))).rejects.toThrow('Enter the name');
    await expect(app.send(emit('disconnect'))).rejects.toThrow('uses the event');
    await app.send(emit('echo', [{ format: 'json', text: ' ' }]));
    await until(() => app.got('echo').length === 1);
    expect(app.got('echo')[0]?.size).toBe(0);
    await expect(app.send(emit('x', [text('a'), { format: 'json', text: '' }]))).rejects.toThrow(
      'Argument 2 is empty',
    );
    await expect(app.send({ type: 'websocket', payload: text('x') })).rejects.toThrow(
      'another type',
    );
    expect(app.log.filter((entry) => entry.kind === 'sent')).toHaveLength(1);
  });

  it('finds and exports messages by event', async () => {
    const app = await setUp();
    await app.connect((await start('v4')).url);
    await app.send(emit('echo', [text('abc')], 5));
    await until(() => app.got('echo').length === 2);
    const found = await app.manager.search(app.tabId, 'ECHO', 0);
    expect(found).toHaveLength(3);
    const path = join(temporaryFolder(), 'log.json');
    await app.manager.exportLog(app.tabId, path);
    const lines = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>[];
    const sent = lines.find((line) => line['type'] === 'sent');
    expect(lines).toContainEqual(
      expect.objectContaining({ event: 'echo', answersNumber: sent?.['number'] }),
    );
  });
});
