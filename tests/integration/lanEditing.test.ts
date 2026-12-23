import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { decodeInvite } from '../../src/main/lan/inviteCode.ts';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import type { Edit } from '../../src/shared/edits.ts';
import { emptyConnections } from '../../src/shared/realtime/request.ts';
import { emptyRequest, type RequestContent } from '../../src/shared/requests.ts';
import { createProject, join, rawPeer, startUser, until, type User } from './lanHelpers.ts';

const libraryOf = ({ services }: User) => services.library.getAll();
const requestOf = (user: User, id: string) => libraryOf(user).requests.find((r) => r.id === id);
const addRequest = (user: User, projectId: string, name: string, content = {}) =>
  user.services.library.createRequest(
    { projectId, folderId: null },
    name,
    { ...emptyRequest(), ...content },
    user.me,
  );
const update = (user: User, id: string, changes: Partial<RequestContent>) =>
  user.lan.edit({
    ...{ kind: 'updateRequest', id, changes },
    base: requestOf(user, id)?.revision ?? 1,
  });

const savedMessage = (name: string) => ({ type: 'websocket', id: randomUUID(), name }) as const;

/** Ann shares a project with one request with Bob, who may edit it. */
async function shared(role: 'viewer' | 'editor' = 'editor') {
  const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
  const project = createProject(a);
  const request = addRequest(a, project.id, 'List', { url: 'http://old' });
  await join(a, b, project.id, role);
  return { a, b, project, request, bobId: b.state.device.id };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('an editor', () => {
  it('can change everything inside a project, and the owner sees it within a second', async () => {
    const { a, b, project, request, bobId } = await shared();
    expect(b.state.access).toEqual([{ rootId: project.id, role: 'editor' }]);
    const started = performance.now();
    await update(b, request.id, { url: 'http://new' });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(requestOf(a, request.id)).toMatchObject({
      ...{ url: 'http://new', revision: 2, updatedBy: bobId },
    });
    // It is stored here too by the time the edit is confirmed.
    expect(requestOf(b, request.id)).toEqual(requestOf(a, request.id));

    const [folder] = await b.lan.edit({
      ...{ kind: 'createFolder', projectId: project.id, parentId: null, name: 'Inner' },
    });
    const folderId = folder?.id ?? '';
    const place = { projectId: project.id, folderId };
    const [made] = await b.lan.edit({
      ...{ kind: 'createRequest', ...place, name: 'Mine', content: emptyRequest() },
    });
    const example = {
      ...{ requestId: made?.id ?? '', name: 'Ok', request: emptyRequest(), status: 200 },
      ...{ statusText: 'OK', headers: [], body: Buffer.from('hé').toString('base64') },
    };
    const [saved] = await b.lan.edit({ kind: 'createExample', ...example });
    expect(Buffer.from(a.services.library.getExampleBody(saved?.id ?? '')).toString()).toBe('hé');
    await b.lan.edit({ kind: 'createEnvironment', projectId: project.id, name: 'Dev' });
    await b.lan.edit({
      ...{ kind: 'createDocument', projectId: project.id, name: 'Notes', content: '# Hi' },
    });
    const ref = { type: 'request', id: request.id } as const;
    await b.lan.edit({ kind: 'rename', item: ref, base: 2, name: 'All' });
    await b.lan.edit({
      kind: 'move',
      item: ref,
      parent: { type: 'folder', id: folderId },
      beforeId: null,
    });
    await b.lan.edit({ kind: 'duplicate', item: ref });
    const deleted = await b.lan.edit({ kind: 'delete', item: { type: 'folder', id: folderId } });
    expect(deleted).toHaveLength(5);
    expect(libraryOf(b).requests).toEqual([]);
    await b.lan.edit({ kind: 'restore', projectId: project.id, items: deleted });
    const sorted = (user: User) =>
      libraryOf(user)
        .requests.map((r) => r.name)
        .sort();
    expect(sorted(a)).toEqual(['All', 'All copy', 'Mine']);
    expect(sorted(b)).toEqual(sorted(a));
    expect(libraryOf(a).documents[0]).toMatchObject({ name: 'Notes', content: '# Hi' });
  });

  it('reaches nothing outside of what is shared', async () => {
    const { a, b, project, request, bobId } = await shared();
    const hidden = createProject(a, 'Hidden');
    const secret = addRequest(a, hidden.id, 'Hidden request');
    const globals = await a.services.variables.create(
      { projectId: null, environmentId: null },
      { key: 'global', value: 'x', isSecret: false },
      a.me,
    );
    const raw = await rawPeer(a.port, await b.services.peers.getIdentity());
    raw.hello(bobId, { how: 'member' });
    await raw.next('welcome');
    const place = { projectId: project.id, folderId: null };
    const hiddenRef = { type: 'request', id: secret.id } as const;
    const root = { type: 'project', id: project.id } as const;
    const attempts: Edit[] = [
      { kind: 'updateRequest', id: secret.id, base: 1, changes: { url: 'x' } },
      { kind: 'delete', item: hiddenRef },
      { kind: 'move', item: hiddenRef, parent: root, beforeId: null },
      {
        ...{ kind: 'move', item: { type: 'request', id: request.id } },
        ...{ parent: { type: 'project', id: hidden.id }, beforeId: null },
      },
      { kind: 'createRequest', ...place, projectId: hidden.id, name: 'x', content: emptyRequest() },
      { kind: 'updateVariable', id: globals.id, base: 1, changes: { value: 'y' } },
      {
        kind: 'createVariable',
        projectId: null,
        environmentId: null,
        key: 'k',
        value: '',
        isSecret: false,
      },
      { kind: 'delete', item: root },
      { kind: 'duplicate', item: root },
      { kind: 'restore', projectId: hidden.id, items: [hiddenRef] },
    ];
    for (const edit of attempts) {
      const editId = randomUUID();
      raw.send({ type: 'edit', editId, rootId: project.id, edit });
      const answer = await until(() => raw.received.find((m) => m['editId'] === editId));
      expect(answer?.type, edit.kind).toBe('rejected');
    }
    expect(libraryOf(a).requests).toEqual([request, secret]);
    expect(libraryOf(a).projects).toHaveLength(2);
    expect(raw.text()).not.toContain('Hidden');
  });

  it('is stopped as soon as the role changes, also for edits that are on their way', async () => {
    const { a, b, project, request, bobId } = await shared();
    const first = update(b, request.id, { url: 'http://late' });
    a.lan.grant(project.id, bobId, 'viewer');
    await expect(first).rejects.toThrow('You can view this, but not change it.');
    await until(() => b.state.access[0]?.role === 'viewer');
    await expect(update(b, request.id, { url: 'x' })).rejects.toThrow('not change it');
    expect(b.notices().at(-1)).toContain('lets you only view “Shop” now');
    expect(requestOf(a, request.id)?.url).toBe('http://old');
    a.lan.grant(project.id, bobId, 'editor');
    await until(() => b.state.access[0]?.role === 'editor');
    await update(b, request.id, { url: 'http://again' });
    expect(requestOf(a, request.id)?.url).toBe('http://again');
  });
});

describe('edits at the same time', () => {
  it('merge if they touch different fields', async () => {
    const { a, b, request } = await shared();
    const base = 1;
    await a.lan.edit({ kind: 'updateRequest', id: request.id, base, changes: { method: 'POST' } });
    await b.lan.edit({ kind: 'updateRequest', id: request.id, base, changes: { url: 'http://b' } });
    expect(requestOf(a, request.id)).toMatchObject({ method: 'POST', url: 'http://b' });
    expect(requestOf(b, request.id)).toEqual(requestOf(a, request.id));
  });

  it('are refused if someone else changed the same field, for the owner as well', async () => {
    const { a, b, request } = await shared();
    const edit = (url: string): Edit => ({
      ...{ kind: 'updateRequest', id: request.id, base: 1, changes: { url } },
    });
    await b.lan.edit(edit('http://b'));
    await expect(a.lan.edit(edit('http://a'))).rejects.toMatchObject({ code: 'conflict' });
    expect(requestOf(a, request.id)?.url).toBe('http://b');
    // The same change twice is no conflict. It happens if an answer got lost.
    await b.lan.edit(edit('http://b'));
    // Nobody is in conflict with their own earlier change.
    await b.lan.edit(edit('http://b2'));
    const { revision = 0 } = requestOf(a, request.id) ?? {};
    await a.lan.edit({
      ...{ kind: 'updateRequest', id: request.id, base: revision, changes: { url: 'http://a' } },
    });
    await expect(b.lan.edit(edit('http://b3'))).rejects.toThrow('URL and parameters');
    expect(requestOf(b, request.id)?.url).toBe('http://a');
  });

  it('tell someone who changed what was deleted', async () => {
    const { a, b, request } = await shared();
    const edit = update(b, request.id, { url: 'http://late' });
    a.services.library.delete({ type: 'request', id: request.id }, a.me);
    await expect(edit).rejects.toThrow('no longer exists');
  });
});

describe('connections', () => {
  it('refuse edits while the owner is offline, and recover', async () => {
    const { a, b, project, request } = await shared();
    await a.stop();
    await until(() => b.state.peers[0]?.link?.status === 'offline');
    await expect(update(b, request.id, { url: 'x' })).rejects.toThrow('offline');
    expect(b.state.access).toEqual([]);
    const copy = await b.lan.edit({ kind: 'duplicate', item: { type: 'project', id: project.id } });
    expect(libraryOf(b).projects.find((p) => p.id === copy[0]?.id)?.hostPeerId).toBeNull();
    await a.restart();
    b.lan.wake();
    await until(() => b.state.access.length === 1);
    await update(b, request.id, { url: 'http://back' });
    expect(requestOf(a, request.id)?.url).toBe('http://back');
  });

  it('tell that an edit is uncertain if the connection breaks before the answer', async () => {
    const { a, b, request } = await shared();
    const edit = update(b, request.id, { url: 'x' });
    const outcome = expect(edit).rejects.toThrow('not clear whether this was saved');
    await b.stop();
    await outcome;
    expect(a.state.peers).toHaveLength(1);
  });

  it('are checked at once when the network changes', async () => {
    const { b } = await shared();
    vi.spyOn(WebSocket.prototype, 'ping').mockImplementation(() => undefined);
    b.lan.wake();
    // Nobody answers, so it gives up and connects again.
    await until(() => b.state.peers[0]?.link?.status !== 'connected', 4_000);
    vi.restoreAllMocks();
    await until(() => b.state.peers[0]?.link?.status === 'connected', 4_000);
  }, 10_000);
});

describe('three people', () => {
  it('edit the same project, and see who is editing', async () => {
    const { a, b, project, request } = await shared();
    const c = await startUser('Cy');
    await join(a, c, project.id, 'editor');
    b.lan.setViewing({ rootId: project.id, id: request.id, isEditing: true });
    await until(() =>
      c.state.presence[0]?.people.some((p) => p.name === 'Bob' && p.isEditing && p.itemId),
    );
    await Promise.all([
      update(b, request.id, { url: 'http://b' }),
      update(c, request.id, { method: 'PUT' }),
      a.lan.edit({ kind: 'updateRequest', id: request.id, base: 1, changes: { description: 'a' } }),
    ]);
    for (const user of [a, b, c]) {
      await until(() => requestOf(user, request.id)?.revision === 4);
      expect(requestOf(user, request.id)).toMatchObject({
        ...{ url: 'http://b', method: 'PUT', description: 'a' },
      });
    }
    // Sharing works in the other direction at the same time.
    const ofBob = createProject(b, 'Of Bob');
    await join(b, a, ofBob.id, 'editor');
    await a.lan.edit({ kind: 'createEnvironment', projectId: ofBob.id, name: 'By Ann' });
    expect(libraryOf(b).environments[0]?.name).toBe('By Ann');
  });
});

describe('a single document', () => {
  it('comes without its project, and an editor can only change that', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a, 'Hidden project');
    const { library } = a.services;
    const document = library.createDocument(project.id, 'Notes', 'one', a.me);
    const other = library.createDocument(project.id, 'Other', 'PRIVATE', a.me);
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    await join(a, b, document.id, 'editor');
    expect(libraryOf(b).documents).toMatchObject([
      { name: 'Notes', projectId: null, hostPeerId: a.state.device.id, workspaceId: b.workspaceId },
    ]);
    const edit = { kind: 'updateDocument', id: document.id, base: 1, content: 'two' } as const;
    await b.lan.edit(edit);
    expect(libraryOf(a).documents.map((d) => d.content)).toEqual(['two', 'PRIVATE']);
    await expect(a.lan.edit({ ...edit, content: 'three' })).rejects.toThrow('Text');
    const item = { type: 'document', id: document.id } as const;
    await expect(b.lan.edit({ kind: 'delete', item })).rejects.toThrow('Only the owner');
    expect((await b.lan.activity(document.id)).map((e) => [e.by.name, e.action])).toEqual([
      ['Bob', 'changed'],
    ]);

    // Then it comes with its project, and goes back to being alone.
    const wire = sent.mock.calls.map(([data]) => String(data)).join('\n');
    expect(wire).not.toMatch(new RegExp(`Hidden|PRIVATE|${project.id}|${other.id}`));
    a.lan.grant(project.id, b.state.device.id, 'viewer');
    await until(() => libraryOf(b).documents.length === 2);
    expect(libraryOf(b).documents[0]).toMatchObject({ projectId: project.id, hostPeerId: null });
    a.lan.revoke(project.id, b.state.device.id);
    await until(() => libraryOf(b).documents[0]?.projectId === null);
    expect(libraryOf(b).projects).toEqual([]);
    a.lan.revoke(document.id, b.state.device.id);
    await until(() => libraryOf(b).documents.length === 0);
    expect(b.notices().slice(-2)).toEqual([
      '“Hidden project” from Ann is no longer shared with you.',
      '“Notes” from Ann is no longer shared with you.',
    ]);
  });
});

describe('the activity list', () => {
  it('tells who did what, but nothing from before sharing or outside the project', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    const old = addRequest(a, project.id, 'Before sharing');
    a.services.library.delete({ type: 'request', id: old.id }, a.me);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await join(a, b, project.id, 'editor');
    const request = addRequest(a, project.id, 'List');
    await until(() => requestOf(b, request.id));
    await update(b, request.id, { url: 'http://b', params: [] });
    const seen = await b.lan.activity(project.id);
    expect(seen.map((e) => [e.by.name, e.action, e.name, e.fields])).toEqual([
      ['Bob', 'changed', 'List', ['URL and parameters']],
      ['Ann', 'created', 'List', []],
    ]);
    const hidden = createProject(a, 'Hidden');
    const ref = { type: 'request', id: request.id } as const;
    a.services.library.move(ref, { type: 'project', id: hidden.id }, null, a.me);
    a.services.library.rename(ref, 'New private name', a.me);
    expect(JSON.stringify(await b.lan.activity(project.id))).not.toContain('private');
    expect((await a.lan.activity(project.id)).length).toBeGreaterThan(seen.length);
  });
});

describe('a WebSocket request', () => {
  const file = { fileId: randomUUID(), fileName: '/Users/ann/PLANTED-folder/frame.bin' };
  const live = {
    ...emptyRequest('websocket'),
    connection: emptyConnections.websocket,
    url: 'ws://localhost/chat',
    messages: [
      { ...savedMessage('Hello'), payload: { format: 'json', text: '{"hi":1}' } },
      { ...savedMessage('Frame'), payload: { format: 'file', file } },
    ],
  } satisfies RequestContent;

  it('is shared with its messages, but only the name of a file', async () => {
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    const { a, b, project } = await shared();
    const { id } = addRequest(a, project.id, 'Chat', live);
    const received = await until(() => requestOf(b, id));
    expect(received).toMatchObject({
      connection: live.connection,
      messages: [live.messages[0], { name: 'Frame', payload: { file: { fileName: 'frame.bin' } } }],
    });

    // Bob changes one message, and Ann's file is still found on her computer.
    a.services.localValues.setFilePath(file.fileId, '/Users/ann/PLANTED-folder/frame.bin');
    const messages = received?.messages.map((m) => ({ ...m, name: `${m.name}!` })) ?? [];
    const connection = { ...live.connection, subprotocols: 'chat.v1' };
    await update(b, id, { messages, connection });
    const now = requestOf(a, id);
    expect(now).toMatchObject({ connection, messages: [{ name: 'Hello!' }, { name: 'Frame!' }] });
    const second = now?.messages[1];
    const payload = second?.type === 'websocket' ? second.payload : undefined;
    expect(payload?.format === 'file' && payload.file?.fileId).toBe(file.fileId);
    expect(sent.mock.calls.map(([data]) => String(data)).join('\n')).not.toContain('PLANTED');
  });

  it('cannot be changed by a viewer, or become another type', async () => {
    const viewing = await shared('viewer');
    const { id } = addRequest(viewing.a, viewing.project.id, 'Chat', live);
    await until(() => requestOf(viewing.b, id));
    await expect(update(viewing.b, id, { messages: [] })).rejects.toThrow();
    expect(requestOf(viewing.a, id)?.messages).toHaveLength(2);

    const { a, b, request } = await shared();
    await expect(update(b, request.id, { connection: live.connection })).rejects.toThrow('type');
    expect(requestOf(a, request.id)?.connection.type).toBe('http');
  });

  it('merges changes to different parts, and reports the same part changed twice', async () => {
    const { a, b, project } = await shared();
    const { id } = addRequest(a, project.id, 'Chat', live);
    await until(() => requestOf(b, id));
    const edit = (changes: Partial<RequestContent>): Edit => ({
      ...{ kind: 'updateRequest', id, base: 1, changes },
    });
    await a.lan.edit(edit({ connection: { ...live.connection, pingSeconds: 5 } }));
    await b.lan.edit(edit({ messages: [] }));
    expect(requestOf(a, id)).toMatchObject({ connection: { pingSeconds: 5 }, messages: [] });
    await expect(a.lan.edit(edit({ messages: live.messages }))).rejects.toMatchObject({
      code: 'conflict',
    });
  });
});

describe('a Socket.IO request', () => {
  const live = (secretId: string | null) =>
    ({
      ...emptyRequest('socketio'),
      url: 'http://localhost:3000',
      connection: {
        ...emptyConnections.socketio,
        namespace: '/chat',
        authPayload: { text: '{"token": "", "room": "{{room}}"}', secretId },
      },
      listeners: [{ type: 'socketio', id: randomUUID(), event: 'news', enabled: true }],
      messages: [
        {
          ...{ type: 'socketio', id: randomUUID(), name: 'Join', event: 'join' },
          args: [
            { format: 'text', text: 'lobby' },
            {
              format: 'file',
              file: { fileId: randomUUID(), fileName: '/Users/ann/PLANTED/a.bin' },
            },
          ],
          ack: { enabled: true, timeoutSeconds: 3 },
        },
      ],
    }) satisfies RequestContent;
  const payloadOf = (user: User, id: string) => {
    const connection = requestOf(user, id)?.connection;
    if (connection?.type !== 'socketio') throw new Error('Wrong type');
    return connection.authPayload;
  };

  it('is shared without the typed values of its auth payload, which each person has', async () => {
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    const { a, b, project } = await shared();
    const secretId = randomUUID();
    await a.services.localValues.setSecret(secretId, AUTH_FIELD, '{"token": "PLANTED-ann"}');
    const content = live(secretId);
    const { id } = addRequest(a, project.id, 'Chat', content);
    const received = await until(() => requestOf(b, id));
    expect(received).toMatchObject({
      connection: {
        namespace: '/chat',
        authPayload: { text: content.connection.authPayload.text },
      },
      listeners: content.listeners,
      messages: [{ event: 'join', ack: { timeoutSeconds: 3 } }],
    });
    expect(JSON.stringify(received?.messages)).toContain('"fileName":"a.bin"');

    // Bob fills in his own, which changes nothing for Ann.
    const { localValues } = b.services;
    const own = payloadOf(b, id).secretId ?? '';
    expect(await localValues.getSecret(own, AUTH_FIELD)).toBeUndefined();
    await localValues.setSecret(own, AUTH_FIELD, '{"token": "PLANTED-bob"}');
    await update(b, id, { listeners: [] });
    expect(requestOf(a, id)?.listeners).toEqual([]);
    expect(payloadOf(a, id).secretId).toBe(secretId);
    expect(await a.services.localValues.getSecret(secretId, AUTH_FIELD)).toContain('ann');
    expect(await localValues.getSecret(payloadOf(b, id).secretId ?? '', AUTH_FIELD)).toContain(
      'bob',
    );

    // A new payload of Bob keeps its values with him.
    const typed = randomUUID();
    await localValues.setSecret(typed, AUTH_FIELD, '{"key": "PLANTED-new"}');
    const authPayload = { text: '{"key": ""}', secretId: typed };
    await update(b, id, { connection: { ...content.connection, authPayload } });
    expect(payloadOf(a, id).text).toBe('{"key": ""}');
    expect(await localValues.getSecret(payloadOf(b, id).secretId ?? '', AUTH_FIELD)).toContain(
      'PLANTED-new',
    );
    expect(sent.mock.calls.map(([data]) => String(data)).join('\n')).not.toContain('PLANTED');
  });

  it('cannot be changed by a viewer', async () => {
    const { a, b, project } = await shared('viewer');
    const { id } = addRequest(a, project.id, 'Chat', live(null));
    await until(() => requestOf(b, id));
    await expect(update(b, id, { listeners: [], messages: [] })).rejects.toThrow();
    expect(requestOf(a, id)).toMatchObject({ listeners: [{ event: 'news' }], revision: 1 });
  });
});

describe('private data in edits', () => {
  it('stays with the person who typed it, and keeps working for both', async () => {
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    const { a, b, project, request } = await shared();
    const [ofAnn, ofBob, file] = [randomUUID(), randomUUID(), randomUUID()];
    await a.services.localValues.setSecret(ofAnn, AUTH_FIELD, 'PLANTED-ann');
    const bearer = (secretId: string) =>
      ({ type: 'bearer', token: { text: '', secretId } }) as const;
    const own = addRequest(a, project.id, 'With password', { auth: bearer(ofAnn) });
    const received = await until(() => requestOf(b, own.id));

    // Bob changes something else, and sends the auth back as he got it.
    await update(b, own.id, { url: 'http://b', auth: received?.auth ?? emptyRequest().auth });
    expect(requestOf(a, own.id)).toMatchObject({ url: 'http://b', auth: bearer(ofAnn) });

    // His own password and file stay on his computer, and are still found afterwards.
    await b.services.localValues.setSecret(ofBob, AUTH_FIELD, 'PLANTED-bob');
    b.services.localValues.setFilePath(file, '/Users/bob/PLANTED/a.txt');
    const body = {
      type: 'binary',
      file: { fileId: file, fileName: '/Users/bob/PLANTED/a.txt' },
    } as const;
    await update(b, request.id, { auth: bearer(ofBob), body });
    const mine = requestOf(b, request.id);
    if (mine?.auth.type !== 'bearer' || mine.body.type !== 'binary') throw new Error('Wrong type');
    const { localValues } = b.services;
    expect(await localValues.getSecret(mine.auth.token.secretId ?? '', AUTH_FIELD)).toBe(
      'PLANTED-bob',
    );
    expect(localValues.getFilePath(mine.body.file?.fileId ?? '')).toContain('a.txt');
    expect(mine.body.file?.fileName).toBe('a.txt');

    await b.lan.edit({
      ...{ kind: 'createVariable', projectId: project.id, environmentId: null },
      ...{ key: 'token', value: 'PLANTED-variable', isSecret: true },
    });
    await b.lan.edit({
      ...{ kind: 'createVariable', projectId: project.id, environmentId: null },
      ...{ key: 'plain', value: 'was-shared', isSecret: false },
    });
    const plain = libraryOf(b).variables.find((v) => v.key === 'plain')?.id ?? '';
    await b.lan.edit({ kind: 'setSecret', id: plain, isSecret: true });
    const valuesOf = async (user: User) => {
      const set = await user.services.variables.setFor(project.id, null);
      return [set.find('token')?.value, set.find('plain')?.value];
    };
    expect(await valuesOf(b)).toEqual(['PLANTED-variable', 'was-shared']);
    expect(await valuesOf(a)).toEqual([undefined, 'was-shared']);
    expect(libraryOf(a).variables.map((v) => v.value)).toEqual(['', '']);
    expect(sent.mock.calls.map(([data]) => String(data)).join('\n')).not.toContain('PLANTED');
  });

  it('cannot be used to reach a secret from somewhere else', async () => {
    const { a, b, project, request, bobId } = await shared();
    const secretId = randomUUID();
    await a.services.localValues.setSecret(secretId, AUTH_FIELD, 'of-ann');
    const auth = { type: 'bearer', token: { text: '', secretId } } as const;
    // Bob knows this ID from a project that is no longer shared with him.
    addRequest(a, createProject(a, 'Hidden').id, 'Hidden request', { auth });
    const raw = await rawPeer(a.port, await b.services.peers.getIdentity());
    raw.hello(bobId, { how: 'member' });
    await raw.next('welcome');
    const { foreignId } = await import('../../src/main/lan/serialize.ts');
    for (const id of [secretId, foreignId(a.state.device.id, secretId)]) {
      const changes = { auth: { ...auth, token: { text: '', secretId: id } } };
      const edit = { kind: 'updateRequest', id: request.id, base: 1, changes };
      raw.send({ type: 'edit', editId: randomUUID(), rootId: project.id, edit });
      await until(() => requestOf(a, request.id)?.auth.type === 'bearer');
      const saved = requestOf(a, request.id)?.auth;
      expect(saved?.type === 'bearer' && saved.token.secretId).not.toBe(secretId);
    }
  });

  it('does not accept text in a password field', async () => {
    const { a, project, request } = await shared();
    const raw = await rawPeer(a.port);
    const { token } = decodeInvite(a.lan.invite(project.id, 'editor').code);
    raw.hello(randomUUID(), { how: 'code', token });
    await raw.next('welcome');
    const auth = { type: 'bearer', token: { text: 'hunter2', secretId: null } };
    const edit = { kind: 'updateRequest', id: request.id, base: 1, changes: { auth } };
    raw.send({ type: 'edit', editId: randomUUID(), rootId: project.id, edit });
    await until(() => raw.isClosed());
    expect(requestOf(a, request.id)?.revision).toBe(1);
  });
});

it('copies a project with its documents, and points their links at the copies', () => {
  return startUser('Ann').then((a) => {
    const { library } = a.services;
    const project = createProject(a);
    const request = addRequest(a, project.id, 'List');
    const other = randomUUID();
    const text = `[List](request:${request.id}) [gone](request:${other})`;
    library.createDocument(project.id, 'Notes', text, a.me);
    const copy = library.duplicate({ type: 'project', id: project.id }, a.me);
    const { documents, requests } = libraryOf(a);
    const copied = requests.find((r) => r.projectId === copy.id)?.id ?? '';
    expect(documents.find((d) => d.projectId === copy.id)?.content).toBe(
      `[List](request:${copied}) [gone](request:${other})`,
    );
  });
});
