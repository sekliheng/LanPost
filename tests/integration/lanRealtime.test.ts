import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { WebSocket } from 'ws';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import type { Edit } from '../../src/shared/edits.ts';
import {
  emptyConnections,
  emptyOutgoing,
  type Listener,
  type SavedMessage,
} from '../../src/shared/realtime/request.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import { createMqttBroker } from '../servers/mqtt.ts';
import { createSocketIOServer } from '../servers/socketio.ts';
import { createWebSocketServer } from '../servers/websocket.ts';
import { connectionsOf } from './connectionHelpers.ts';
import { listen } from './httpServers.ts';
import { createProject, join, startUser, until, type User } from './lanHelpers.ts';

type LiveType = 'websocket' | 'socketio' | 'mqtt';

const file = { fileId: randomUUID(), fileName: '/Users/ann/PLANTED-folder/frame.bin' };
const named = (name: string) => ({ id: randomUUID(), name });
const text = (value: string) => ({ format: 'text', text: value }) as const;

/** A request of each type that uses everything it has, with a password of Ann. */
const requests: Record<LiveType, (url: string, secretId: string) => RequestContent> = {
  websocket: (url, secretId) => ({
    ...{ ...emptyRequest('websocket'), url: `${url}/echo` },
    headers: [newRow('X-Key', '{{key}}')],
    auth: { type: 'bearer', token: { text: '', secretId } },
    connection: { ...emptyConnections.websocket, pingSeconds: 7 },
    messages: [
      { ...named('Hello'), type: 'websocket', payload: text('hi {{room}}') },
      { ...named('Frame'), type: 'websocket', payload: { format: 'file', file } },
    ],
  }),
  socketio: (url, secretId) => ({
    ...{ ...emptyRequest('socketio'), url },
    connection: {
      ...emptyConnections.socketio,
      ...{ allEvents: false, authPayload: { text: '{"token": "", "key": "{{key}}"}', secretId } },
    },
    listeners: [{ type: 'socketio', id: randomUUID(), event: 'echo', enabled: true }],
    messages: [
      {
        ...{ ...named('Hello'), ...emptyOutgoing.socketio, event: 'echo' },
        args: [text('hi {{room}}'), { format: 'file', file }],
      },
    ],
  }),
  mqtt: (url, secretId) => ({
    ...{ ...emptyRequest('mqtt'), url },
    auth: { type: 'basic', username: 'someone', password: { text: '', secretId } },
    connection: {
      ...{ ...emptyConnections.mqtt, keepAliveSeconds: 33, sessionExpirySeconds: 5 },
      will: { enabled: true, topic: 'gone', payload: text('bye {{room}}'), qos: 1, retain: false },
    },
    listeners: [
      {
        ...{ type: 'mqtt', id: randomUUID(), topic: '{{room}}/#', qos: 1, enabled: true },
        ...{ color: 'purple', description: 'The room' },
      },
    ],
    messages: [
      {
        ...{ ...named('Hello'), ...emptyOutgoing.mqtt, topic: '{{room}}/x', qos: 1 },
        ...{ payload: text('hi {{room}}'), retain: true },
        properties: {
          ...{ contentType: 'text/plain', responseTopic: 'back', correlationData: 'c' },
          ...{ expirySeconds: 60, user: [{ key: 'k', value: 'v' }] },
        },
      },
      { ...named('Frame'), ...emptyOutgoing.mqtt, topic: 'f', payload: { format: 'file', file } },
    ],
  }),
};

const servers: Record<LiveType, () => Promise<string>> = {
  websocket: async () => {
    const server = createWebSocketServer();
    onTestFinished(() => void server.close());
    return `ws://127.0.0.1:${await listen(server as unknown as Server)}`;
  },
  socketio: async () => {
    const { server, io } = createSocketIOServer('v4');
    onTestFinished(() => void io.close());
    return `http://127.0.0.1:${await listen(server as unknown as Server)}`;
  },
  mqtt: async () => {
    const broker = await createMqttBroker();
    onTestFinished(() => broker.close());
    return `mqtt://127.0.0.1:${await listen(broker.server)}`;
  },
};

const libraryOf = ({ services }: User) => services.library.getAll();
const requestOf = (user: User, id: string) => libraryOf(user).requests.find((r) => r.id === id);

/** Everything that goes from one TreePost to another. Those lines are always encrypted. */
function recordWire(): () => string {
  const sent: string[] = [];
  const { send } = WebSocket.prototype;
  vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (
    this: WebSocket & { _socket?: TLSSocket },
    ...args: unknown[]
  ) {
    if (this._socket?.encrypted) sent.push(String(args[0]));
    return (send as (...all: unknown[]) => void).apply(this, args);
  });
  return () => sent.join('\n');
}

async function shared(type: LiveType, role: 'viewer' | 'editor') {
  const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
  const project = createProject(a);
  const url = await servers[type]();
  const secretId = randomUUID();
  await a.services.localValues.setSecret(secretId, AUTH_FIELD, 'PLANTED-ann');
  a.services.localValues.setFilePath(file.fileId, file.fileName);
  const owner = { projectId: project.id, environmentId: null };
  const { variables, library } = a.services;
  await variables.create(owner, { key: 'room', value: 'hall', isSecret: false }, a.me);
  await variables.create(owner, { key: 'key', value: 'PLANTED-variable', isSecret: true }, a.me);
  const content = requests[type](url, secretId);
  const place = { projectId: project.id, folderId: null };
  const { id } = library.createRequest(place, 'Live', content, a.me);
  await join(a, b, project.id, role);
  await until(() => requestOf(b, id));
  return { a, b, project, content, id };
}

const withoutFiles = (value: unknown) =>
  JSON.parse(
    JSON.stringify(value, (key, inner: unknown) =>
      ['fileId', 'secretId'].includes(key) ? undefined : inner,
    ).replaceAll('/Users/ann/PLANTED-folder/', ''),
  ) as object;

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(['websocket', 'socketio', 'mqtt'] as const)('a shared %s request', (type) => {
  it('arrives whole, and both connect from their own computer without sharing more', async () => {
    const wire = recordWire();
    const { a, b, project, content, id } = await shared(type, 'viewer');
    const received = requestOf(b, id);
    const { connection, messages, listeners, headers, url } = content;
    expect(withoutFiles(received)).toMatchObject(
      withoutFiles({ connection, messages, listeners, headers, url }),
    );

    // Bob has no value for the secret variable and the password until he fills them in.
    const { localValues, variables } = b.services;
    const key = libraryOf(b).variables.find((v) => v.key === 'key');
    await variables.setLocal(key?.id ?? '', 'PLANTED-bob');
    const secretOf = (r: RequestContent) => {
      if (r.connection.type === 'socketio') return r.connection.authPayload.secretId;
      if (r.auth.type === 'basic') return r.auth.password.secretId;
      return r.auth.type === 'bearer' ? r.auth.token.secretId : null;
    };
    const own = secretOf(received ?? content) ?? '';
    expect(await localValues.getSecret(own, AUTH_FIELD)).toBeUndefined();
    const typed = type === 'socketio' ? '{"token": "PLANTED-bob", "key": "{{key}}"}' : 'PLANTED-b';
    await localValues.setSecret(own, AUTH_FIELD, typed);
    const anns = secretOf(content) ?? '';
    if (type === 'socketio') {
      await a.services.localValues.setSecret(anns, AUTH_FIELD, '{"token": "PLANTED-ann"}');
    }

    const [first, second] = [connectionsOf(a), connectionsOf(b)];
    for (const [user, live] of [
      [a, first],
      [b, second],
    ] as const) {
      const request = requestOf(user, id);
      if (!request) throw new Error('Not there');
      await live.connect(request, project.id);
      if (type === 'mqtt') await until(() => live.says('Subscribed to “hall/#”'));
    }
    const [hello] = content.messages as [SavedMessage];
    if (hello.type === 'socketio') hello.args = hello.args.slice(0, 1);
    await second.send(hello);
    await until(() => second.received().some(({ preview }) => preview.includes('hi hall')));
    if (type === 'mqtt') {
      // Both are on the same broker with IDs of their own, so both get it.
      await until(() => first.received().some(({ preview }) => preview === 'hi hall'));
      const idOf = ({ status }: typeof first) =>
        status()?.info.find(([name]) => name === 'Client ID')?.[1];
      expect(idOf(first)).toBeTruthy();
      expect(idOf(first)).not.toBe(idOf(second));
      expect(wire()).not.toContain(idOf(first));
      expect(wire()).not.toContain(idOf(second));
    }
    expect([first.phase(), second.phase()]).toEqual(['connected', 'connected']);
    // A round over the wire, so that everything before it is recorded.
    a.services.library.rename({ type: 'request', id }, 'Renamed', a.me);
    await until(() => requestOf(b, id)?.name === 'Renamed');
    expect(wire()).toContain('hi {{room}}');
    expect(wire()).not.toMatch(/PLANTED|hi hall/);
  });

  it('cannot be changed by a viewer', async () => {
    const { a, b, content, id } = await shared(type, 'viewer');
    const listeners: Listener[] = [];
    const edits = [
      { messages: [] },
      { listeners },
      { connection: content.connection },
      { url: '' },
    ];
    for (const changes of edits) {
      await expect(b.lan.edit({ kind: 'updateRequest', id, base: 1, changes })).rejects.toThrow();
    }
    expect(requestOf(a, id)?.revision).toBe(1);
  });

  it('merges what two people change, and reports what both changed', async () => {
    const { a, b, project, content, id } = await shared(type, 'editor');
    const { connection } = content;
    if (connection.type === 'http') throw new Error('Wrong type');
    const retry = { enabled: true, maxAttempts: 9 };
    const edit = (changes: Partial<RequestContent>): Edit => ({
      ...{ kind: 'updateRequest', id, base: 1, changes },
    });
    await b.lan.edit(edit({ connection: { ...connection, retry } }));
    await a.lan.edit(edit({ messages: [] }));
    await until(() => requestOf(b, id)?.messages.length === 0);
    expect(requestOf(b, id)).toMatchObject({ connection: { retry }, messages: [] });
    await expect(
      b.lan.edit(edit({ messages: content.messages.slice(0, 1) })),
    ).rejects.toMatchObject({ code: 'conflict' });
    const seen = await a.lan.activity(project.id);
    expect(seen.map((entry) => entry.by.name)).toContain('Bob');

    const root = project.id;
    b.lan.setViewing({ rootId: root, id, isEditing: true });
    await until(() =>
      a.state.presence
        .find((p) => p.rootId === root)
        ?.people.some((p) => p.name === 'Bob' && p.itemId === id && p.isEditing),
    );
  });
});
