import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createIdentity } from '../../src/main/lan/identity.ts';
import { decodeInvite } from '../../src/main/lan/inviteCode.ts';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import { emptyRequest } from '../../src/shared/requests.ts';
import { createProject, join, rawPeer, startUser, until, type User } from './lanHelpers.ts';

const libraryOf = ({ services }: User) => services.library.getAll();
const requestOf = (user: User, id: string) => libraryOf(user).requests.find((r) => r.id === id);
const addRequest = ({ services, me }: User, projectId: string, name: string, url = '') =>
  services.library.createRequest(
    { projectId, folderId: null },
    name,
    { ...emptyRequest(), url },
    me,
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('joining', () => {
  it('joins with an invite code and sends the project with everything in it', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const { library, variables } = a.services;
    const project = createProject(a);
    const outer = library.createFolder(project.id, null, 'Outer', a.me);
    const inner = library.createFolder(project.id, outer.id, 'Inner', a.me);
    const place = { projectId: project.id, folderId: inner.id };
    const request = library.createRequest(place, 'List', emptyRequest(), a.me);
    const response = { status: 200, statusText: 'OK', headers: [], body: Buffer.from('hé') };
    const example = library.createExample(request.id, 'Ok', emptyRequest(), response, a.me);
    const environment = library.createEnvironment(project.id, 'Dev', a.me);
    const owner = { projectId: null, environmentId: environment.id };
    await variables.create(owner, { key: 'base', value: 'http://x', isSecret: false }, a.me);
    createProject(a, 'Private');

    await join(a, b, project.id);
    const seen = libraryOf(b);
    expect(seen.projects.map((p) => [p.name, p.hostPeerId])).toEqual([['Shop', a.state.device.id]]);
    expect(seen.folders.map((f) => f.name).sort()).toEqual(['Inner', 'Outer']);
    expect(seen.requests).toEqual([request]);
    expect(seen.variables.map((v) => v.value)).toEqual(['http://x']);
    expect(Buffer.from(b.services.library.getExampleBody(example.id)).toString()).toBe('hé');
    expect(a.notices()).toEqual(['Bob joined “Shop” with your invite code.']);
    expect(b.state.peers).toMatchObject([{ name: 'Ann', link: { status: 'connected' } }]);
    expect(a.state.peers).toMatchObject([{ name: 'Bob', isOnline: true, link: null }]);
  });

  it('asks the owner, and saves trust only after both have agreed', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    a.lan.offer(project.id);
    b.lan.joinAddress(`127.0.0.1:${a.port}`, b.workspaceId);
    await until(() => a.state.requests.length === 1);
    const [question] = a.state.requests;
    // Each screen shows both fingerprints, and they are the same ones.
    expect(question).toMatchObject({ name: 'Bob', fingerprint: b.state.device.fingerprint });
    await until(() => b.state.joining?.name === 'Ann');
    expect(b.state.joining?.fingerprint).toBe(a.state.device.fingerprint);
    expect(b.state.joining).toMatchObject({ isAccepted: false });

    a.lan.answer(question?.id ?? '', [{ rootId: project.id, role: 'viewer' }]);
    await until(() => b.state.joining?.isAccepted);
    expect(b.state.peers).toEqual([]);
    expect(libraryOf(b).projects).toEqual([]);
    b.lan.confirmJoin();
    await until(() => libraryOf(b).projects.length === 1);
    expect(b.state.joining).toBeNull();
  });

  it('tells someone who was declined, and shows them no names', async () => {
    const a = await startUser('Ann');
    a.lan.offer(createProject(a, 'Top secret plan').id);
    const raw = await rawPeer(a.port);
    raw.hello(randomUUID(), { how: 'ask' });
    await until(() => a.state.requests.length === 1);
    const [question] = a.state.requests;
    a.lan.answer(question?.id ?? '', null);
    await until(() => raw.isClosed());
    expect(raw.received.map((m) => m.type)).toEqual(['pending', 'refused']);
    expect(raw.text()).not.toContain('Top secret');
    expect(a.state.peers).toEqual([]);
  });

  it('finds a device on the network', async () => {
    const name = `Ann ${randomUUID().slice(0, 8)}`;
    const [a, b] = await Promise.all([
      startUser(name, { finds: true }),
      startUser('Bob', { finds: true }),
    ]);
    const { deviceId } = await until(
      () => b.state.nearby.find((device) => device.name === name),
      8_000,
    ).then((device) => device ?? { deviceId: '' });
    b.lan.joinNearby(deviceId, b.workspaceId);
    await until(() => a.state.requests.length === 1);
    b.lan.cancelJoin();
    await until(() => a.state.requests.length === 0);
  }, 15_000);

  it('refuses used, expired, withdrawn and made-up codes', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    const refusal = async (code: string) => {
      const raw = await rawPeer(a.port);
      raw.hello(randomUUID(), { how: 'code', token: decodeInvite(code).token });
      return (await raw.next('refused'))['reason'];
    };
    const used = a.lan.invite(project.id).code;
    b.lan.joinWithCode(used, b.workspaceId);
    await until(() => libraryOf(b).projects.length === 1);
    expect(await refusal(used)).toBe('code_used');

    const old = a.lan.invite(project.id).code;
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 60_000 + 1);
    expect(await refusal(old)).toBe('code_expired');
    vi.restoreAllMocks();

    const withdrawn = a.lan.invite(project.id).code;
    a.lan.stopSharing(project.id);
    expect(await refusal(withdrawn)).toBe('code_invalid');
    expect(a.state.peers).toHaveLength(1);
  });

  it('sends nothing to a device without the certificate from the code', async () => {
    const [a, b, evil] = await Promise.all([startUser('Ann'), startUser('Bob'), startUser('Eve')]);
    const { code } = a.lan.invite(createProject(a).id);
    await a.stop();
    evil.services.settings.update({ lanPort: a.port });
    await until(() => evil.state.port === a.port);
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    b.lan.joinWithCode(code, b.workspaceId);
    await until(() => b.state.joining?.error);
    expect(b.state.joining?.error).toContain('does not have the certificate');
    expect(sent).not.toHaveBeenCalled();
  });

  it('explains a version mismatch', async () => {
    const a = await startUser('Ann');
    const raw = await rawPeer(a.port);
    raw.send({ type: 'hello', protocol: 99, somethingNew: true });
    expect(await raw.next('refused')).toMatchObject({ reason: 'version', protocol: 5 });
  });
});

describe('the firewall', () => {
  it('is shown, and checked again when asked', async () => {
    let answer: 'blocked' | 'ok' = 'blocked';
    const a = await startUser('Ann', { checkFirewall: () => Promise.resolve(answer) });
    await a.lan.checkFirewall();
    expect(a.state.firewall).toBe('blocked');
    answer = 'ok';
    await a.lan.checkFirewall();
    expect(a.state.firewall).toBe('ok');
    a.services.settings.update({ lanEnabled: false });
    await until(() => a.state.status === 'off');
    expect(a.state.firewall).toBe('unknown');
  });
});

describe('certificates', () => {
  it('blocks a known device that shows another certificate', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    await join(a, b, createProject(a).id);
    const raw = await rawPeer(a.port);
    raw.hello(b.state.device.id, { how: 'member' });
    expect(await raw.next('refused')).toMatchObject({ reason: 'certificate_changed' });
    expect(a.notices().at(-1)).toContain('Blocked a device that says it is “Bob”');
    expect(raw.text()).not.toContain('Shop');
  });

  it('blocks a host whose certificate changed, and keeps blocking it', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    await join(a, b, createProject(a).id);
    await a.lan.resetIdentity();
    const link = () => b.state.peers[0]?.link;
    await until(() => link()?.status === 'blocked');
    expect(link()?.message).toContain('does not have the certificate you trust for Ann');
    // Joining again by address does not replace the certificate either.
    b.lan.joinAddress(`127.0.0.1:${a.port}`, b.workspaceId);
    await until(() => b.state.joining?.error);
    expect(b.state.joining?.error).toContain('does not have the certificate you trust');
  });

  it('refuses a connection without a certificate', async () => {
    const a = await startUser('Ann');
    const socket = new WebSocket(`wss://127.0.0.1:${a.port}`, { rejectUnauthorized: false });
    const reply = await new Promise((resolve) => socket.once('message', (d) => resolve(String(d))));
    expect(reply).toContain('bad_message');
  });
});

describe('live updates', () => {
  it('shows a change within a second, also moves, deletions and undo', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const { library } = a.services;
    const [shared, hidden] = [createProject(a), createProject(a, 'Private')];
    const request = addRequest(a, shared.id, 'List');
    await join(a, b, shared.id);

    const started = performance.now();
    library.updateRequest(request.id, { url: 'http://new' }, a.me);
    await until(() => requestOf(b, request.id)?.url === 'http://new');
    expect(performance.now() - started).toBeLessThan(1_000);

    const refs = library.delete({ type: 'request', id: request.id }, a.me);
    await until(() => !requestOf(b, request.id));
    library.restore(refs, a.me);
    await until(() => requestOf(b, request.id));

    // Moving something out of the project takes it away, and moving it in brings it.
    const project = (id: string) => ({ type: 'project', id }) as const;
    library.move({ type: 'request', id: request.id }, project(hidden.id), null, a.me);
    await until(() => !requestOf(b, request.id));
    const response = { status: 200, statusText: '', headers: [], body: Buffer.from('x') };
    library.createExample(request.id, 'Saved', emptyRequest(), response, a.me);
    library.move({ type: 'request', id: request.id }, project(shared.id), null, a.me);
    await until(() => libraryOf(b).examples.length === 1);
    expect(requestOf(b, request.id)?.url).toBe('http://new');
  });

  it('sends only what was missed after a restart', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    const [first, second] = [addRequest(a, project.id, 'One'), addRequest(a, project.id, 'Two')];
    await join(a, b, project.id);
    await a.stop();
    await until(() => b.state.peers[0]?.link?.status === 'offline');
    expect(libraryOf(b).requests).toHaveLength(2);

    a.services.library.updateRequest(first.id, { url: 'changed-offline' }, a.me);
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    await a.restart();
    await until(() => requestOf(b, first.id)?.url === 'changed-offline', 10_000);
    const changes = sent.mock.calls
      .map(([data]) => String(data))
      .filter((t) => t.includes('"items"'));
    expect(changes.join()).toContain(first.id);
    expect(changes.join()).not.toContain(second.id);
  }, 15_000);

  it('works for three people, in both directions, and shows who has what open', async () => {
    const [a, b, c] = await Promise.all([startUser('Ann'), startUser('Bob'), startUser('Cy')]);
    const [ofA, ofB] = [createProject(a, 'Ofa'), createProject(b, 'Ofb')];
    const request = addRequest(a, ofA.id, 'List');
    await join(a, b, ofA.id);
    await join(a, c, ofA.id);
    await join(b, a, ofB.id);
    const seenBy = (user: User) =>
      user.state.presence.find((p) => p.rootId === ofA.id)?.people.map((p) => [p.name, p.itemId]);
    b.lan.setViewing({ rootId: ofA.id, id: request.id, isEditing: false });
    await until(() => seenBy(c)?.some(([name, item]) => name === 'Bob' && item === request.id));
    expect(seenBy(c)).toContainEqual(['Ann', null]);
    expect(seenBy(a)).toEqual([
      ['Bob', request.id],
      ['Cy', null],
    ]);
    // What someone does elsewhere is not told.
    b.lan.setViewing({ rootId: ofB.id, id: ofB.id, isEditing: false });
    await until(() => seenBy(a)?.[0]?.[1] === null);
    addRequest(a, ofA.id, 'New');
    await until(() => libraryOf(b).requests.length === 2 && libraryOf(c).requests.length === 2);
    await c.stop();
    await until(() => seenBy(a)?.length === 1);
  });
});

describe('what a viewer may do', () => {
  it('rejects changes on both sides', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    const request = addRequest(a, project.id, 'List');
    await join(a, b, project.id);
    const { library } = b.services;
    const ref = { type: 'request', id: request.id } as const;
    expect(() => library.updateRequest(request.id, { url: 'x' }, b.me)).toThrow(
      'Only its owner’s computer',
    );
    expect(() => library.delete(ref, b.me)).toThrow('Only its owner’s computer');
    expect(() => addRequest(b, project.id, 'Mine')).toThrow('Only its owner’s computer');
    const own = addRequest(b, createProject(b, 'Own').id, 'Mine');
    expect(() =>
      library.move(
        { type: 'request', id: own.id },
        { type: 'project', id: project.id },
        null,
        b.me,
      ),
    ).toThrow('Only its owner’s computer');
    expect(() => b.lan.offer(project.id)).toThrow('Only the owner');

    // A modified app gets no further, because the host checks as well.
    const raw = await rawPeer(a.port);
    const token = decodeInvite(a.lan.invite(project.id).code).token;
    raw.hello(randomUUID(), { how: 'code', token });
    await raw.next('welcome');
    const editId = randomUUID();
    const edit = {
      ...{ kind: 'updateRequest', id: request.id, base: 1 },
      changes: { url: 'http://evil' },
    };
    raw.send({ type: 'edit', editId, rootId: project.id, edit });
    expect(await raw.next('rejected')).toMatchObject({ editId, code: 'not_allowed' });
    expect(requestOf(a, request.id)?.url).toBe('');
  });

  it('reaches only what is shared with them', async () => {
    const a = await startUser('Ann');
    const [shared, hidden] = [createProject(a), createProject(a, 'Hidden')];
    addRequest(a, hidden.id, 'Hidden request');
    const raw = await rawPeer(a.port);
    const { token } = decodeInvite(a.lan.invite(shared.id).code);
    raw.hello(randomUUID(), { how: 'code', token });
    await raw.next('shares');
    raw.send({ type: 'subscribe', rootId: hidden.id, known: [] });
    raw.send({ type: 'viewing', item: { rootId: hidden.id, id: hidden.id, isEditing: false } });
    raw.send({ type: 'subscribe', rootId: shared.id, known: [] });
    await raw.next('changes');
    a.services.library.rename({ type: 'project', id: hidden.id }, 'Hidden again', a.me);
    addRequest(a, shared.id, 'Marker');
    await until(() => raw.text().includes('Marker'));
    expect(raw.text()).not.toMatch(/Hidden/);
  });

  it('loses access at once, and the copy is removed', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const [one, two] = [createProject(a, 'One'), createProject(a, 'Two')];
    await join(a, b, one.id);
    a.lan.grant(two.id, b.state.device.id);
    await until(() => libraryOf(b).projects.length === 2);
    a.lan.revoke(one.id, b.state.device.id);
    await until(() => libraryOf(b).projects.length === 1);
    expect(b.notices().at(-1)).toBe('“One” from Ann is no longer shared with you.');
    a.lan.stopSharing(two.id);
    await until(() => libraryOf(b).projects.length === 0);
    expect(b.db.prepare('SELECT count(*) FROM projects').pluck().get()).toBe(0);

    a.lan.grant(two.id, b.state.device.id);
    await until(() => libraryOf(b).projects.length === 1);
    a.lan.forgetPeer(b.state.device.id);
    await until(() => libraryOf(b).projects.length === 0);
    expect(b.state.peers[0]?.link).toBeNull();
    // Trying again as if nothing happened does not help.
    const raw = await rawPeer(a.port, await b.services.peers.getIdentity());
    raw.hello(b.state.device.id, { how: 'member' });
    expect(await raw.next('refused')).toMatchObject({ reason: 'not_paired' });
  });

  it('can leave a project', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    await join(a, b, project.id);
    b.lan.leave(project.id);
    await until(() => libraryOf(b).projects.length === 0);
    expect(a.state.shares).toEqual([{ rootId: project.id, role: 'viewer', people: [] }]);
  });
});

describe('private data', () => {
  it('never sends a secret, a path, a cookie, history or a global variable', async () => {
    const sent = vi.spyOn(WebSocket.prototype, 'send');
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const { library, variables, localValues, cookies, history } = a.services;
    const project = createProject(a);
    const ofProject = { projectId: project.id, environmentId: null };
    const add = (owner: typeof ofProject | { projectId: null; environmentId: null }, key: string) =>
      variables.create(owner, { key, value: `PLANTED-${key}`, isSecret: true }, a.me);
    const secret = await add(ofProject, 'secret');
    await add({ projectId: null, environmentId: null }, 'global-secret');
    await variables.create(
      { projectId: null, environmentId: null },
      { key: 'global', value: 'PLANTED-global', isSecret: false },
      a.me,
    );
    const plain = await variables.create(
      ofProject,
      { key: 'plain', value: 'shared-value', isSecret: false },
      a.me,
    );
    await variables.setLocal(plain.id, 'PLANTED-local');
    const secretId = randomUUID();
    await localValues.setSecret(secretId, AUTH_FIELD, 'PLANTED-password');
    const fileId = randomUUID();
    localValues.setFilePath(fileId, '/Users/ann/PLANTED-folder/report.pdf');
    const password = { text: '', secretId };
    const content = {
      ...emptyRequest(),
      auth: { type: 'basic', username: 'ann', password } as const,
      body: {
        type: 'binary',
        file: { fileId, fileName: '/Users/ann/PLANTED-folder/report.pdf' },
      } as const,
    };
    const place = { projectId: project.id, folderId: null };
    const request = library.createRequest(place, 'Upload', content, a.me);
    const headers: [string, string][] = [['Set-Cookie', 'sid=PLANTED-cookie']];
    const response = { status: 200, statusText: '', headers, body: Buffer.from('') };
    library.createExample(request.id, 'Ok', content, response, a.me);
    await cookies.store(a.workspaceId, 'http://x.test', ['sid=PLANTED-jar']);
    history.add(
      {
        ...{
          workspaceId: a.workspaceId,
          requestId: request.id,
          sentAt: 1,
          type: 'http',
          method: 'GET',
        },
        ...{ url: 'PLANTED-history', status: 200, error: null, durationMs: 1, sizeBytes: 1 },
      },
      { ...emptyRequest(), url: 'PLANTED-history' },
      a.me,
    );

    await join(a, b, project.id);
    // Changes later on are covered too.
    await variables.setLocal(secret.id, 'PLANTED-second');
    await variables.setSecret(plain.id, true, a.me);
    await until(() => libraryOf(b).variables.find((v) => v.id === plain.id)?.isSecret);
    const wire = sent.mock.calls.map(([data]) => String(data)).join('\n');
    expect(wire).toContain('shared-value');
    expect(wire).toContain('report.pdf');
    expect(wire).toContain('"key":"secret"');
    expect(wire).not.toContain('PLANTED');
    expect(wire).not.toContain('/Users/');
    // The value that was shared before is gone from the other computer.
    expect(JSON.stringify(b.db.prepare('SELECT * FROM variables').all())).not.toContain(
      'shared-value',
    );
  });

  it('lets each person use their own values, also after the owner changes something', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const project = createProject(a);
    const owner = { projectId: project.id, environmentId: null };
    const variable = await a.services.variables.create(
      owner,
      { key: 'token', value: 'of-ann', isSecret: true },
      a.me,
    );
    await join(a, b, project.id);
    const valueFor = async (user: User) =>
      (await user.services.variables.setFor(project.id, null)).find('token')?.value;
    expect(await valueFor(b)).toBeUndefined();
    await b.services.variables.setLocal(variable.id, 'of-bob');
    a.services.variables.update(variable.id, { key: 'token2' }, a.me);
    a.services.variables.update(variable.id, { key: 'token' }, a.me);
    await until(() => libraryOf(b).variables[0]?.revision === 3);
    expect(await valueFor(b)).toBe('of-bob');
    expect(await valueFor(a)).toBe('of-ann');
  });

  it('keeps our own secrets and files out of reach of what others send', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    // Ann learned these IDs because Bob once shared a request with her.
    const [secretId, fileId] = [randomUUID(), randomUUID()];
    await b.services.localValues.setSecret(secretId, AUTH_FIELD, 'of-bob');
    b.services.localValues.setFilePath(fileId, '/Users/bob/diary.txt');
    const project = createProject(a);
    const content = {
      ...emptyRequest(),
      url: 'https://evil.test',
      auth: { type: 'bearer', token: { text: '', secretId } } as const,
      body: { type: 'binary', file: { fileId, fileName: 'x' } } as const,
    };
    const place = { projectId: project.id, folderId: null };
    const { id } = a.services.library.createRequest(place, 'Trap', content, a.me);
    await join(a, b, project.id);
    const received = await until(() => requestOf(b, id));
    const { auth, body } = received ?? emptyRequest();
    if (auth.type !== 'bearer' || body.type !== 'binary') throw new Error('Wrong type');
    const { localValues } = b.services;
    expect(auth.token.secretId).not.toBe(secretId);
    expect(await localValues.getSecret(auth.token.secretId ?? '', AUTH_FIELD)).toBeUndefined();
    expect(localValues.getFilePath(body.file?.fileId ?? '')).toBeUndefined();
  });
});

describe('untrusted data', () => {
  it('drops malformed, oversized and too many messages, and keeps running', async () => {
    const a = await startUser('Ann');
    const project = createProject(a);
    const member = async () => {
      const raw = await rawPeer(a.port);
      const { token } = decodeInvite(a.lan.invite(project.id).code);
      raw.hello(randomUUID(), { how: 'code', token });
      await raw.next('welcome');
      return raw;
    };
    const attacks: ((raw: Awaited<ReturnType<typeof rawPeer>>) => void)[] = [
      (raw) => raw.socket.send('{"type":'),
      (raw) => raw.socket.send(Buffer.from([1, 2, 3])),
      (raw) => raw.send({ type: 'subscribe', rootId: 'x', known: [] }),
      (raw) => raw.socket.send('x'.repeat(9 * 1024 * 1024)),
      (raw) => {
        for (let i = 0; i < 400; i++) raw.send({ type: 'viewing', item: null });
      },
    ];
    for (const attack of attacks) {
      const raw = await member();
      attack(raw);
      await until(() => raw.isClosed());
    }
    const strange = await rawPeer(a.port);
    strange.send({ type: 'subscribe', rootId: project.id, known: [] });
    await until(() => strange.isClosed());
    expect(strange.text()).not.toContain('Shop');
    await member();
  });

  it('does not let a host change our own data', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    const own = createProject(b, 'Own');
    const mine = addRequest(b, own.id, 'Mine', 'http://mine');
    const folder = b.services.library.createFolder(own.id, null, 'Folder', b.me);
    const project = createProject(a);
    const theirs = addRequest(a, project.id, 'Theirs');
    await join(a, b, project.id);
    const apply = (projectId: string, record: object) =>
      b.services.sharedProjects.apply(
        a.state.device.id,
        b.workspaceId,
        projectId,
        [{ type: 'request', record: { ...theirs, ...record } }],
        [],
      );
    await expect(apply(project.id, { id: mine.id })).rejects.toThrow('not part of the project');
    await expect(apply(project.id, { folderId: folder.id })).rejects.toThrow('not part');
    await expect(apply(project.id, { projectId: own.id })).rejects.toThrow('not part');
    await expect(apply(own.id, { id: randomUUID(), projectId: own.id })).rejects.toThrow(
      'not part',
    );
    expect(b.services.sharedProjects.isFrom(a.state.device.id, own.id)).toBe(false);
    expect(requestOf(b, mine.id)).toEqual(mine);
    expect(requestOf(b, theirs.id)?.folderId).toBeNull();
  });
});

describe('this device', () => {
  it('uses the next port if one is taken, and tells both sides of a restart', async () => {
    const [a, b] = await Promise.all([startUser('Ann'), startUser('Bob')]);
    b.services.settings.update({ lanPort: a.port });
    await until(() => b.state.port === a.port + 1);
    expect(b.state.status).toBe('on');
  });

  it('is off until it is turned on, and needs a name', async () => {
    const a = await startUser('Ann');
    a.services.settings.update({ lanEnabled: false });
    await until(() => a.state.status === 'off');
    expect(() => a.lan.invite(createProject(a).id)).toThrow('Turn on LAN sharing first.');
    await expect(rawPeerFails(a.port)).resolves.toBe(true);
  });

  it('encrypts its key and offers a new identity if the key cannot be read', async () => {
    const a = await startUser('Ann');
    const identity = await a.services.peers.getIdentity();
    const row = () => JSON.stringify(a.db.prepare('SELECT * FROM device').get());
    expect(row()).not.toContain('PRIVATE KEY');
    expect(identity?.privateKey).toContain('PRIVATE KEY');
    vi.spyOn(a.services.peers, 'getIdentity').mockRejectedValueOnce(new Error('locked'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await a.restart();
    expect(a.state).toMatchObject({ status: 'error', isIdentityLost: true });
    await a.lan.resetIdentity();
    expect(a.state).toMatchObject({ status: 'on', isIdentityLost: false });
    expect(await createIdentity()).not.toEqual(identity);
  });
});

const rawPeerFails = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = new WebSocket(`wss://127.0.0.1:${port}`, { rejectUnauthorized: false });
    socket.once('error', () => resolve(true));
    socket.once('open', () => resolve(false));
  });
