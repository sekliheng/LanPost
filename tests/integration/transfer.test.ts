import { describe, expect, it } from 'vitest';
import { generateCode } from '../../src/main/http/code.ts';
import { createServices } from '../../src/main/services/index.ts';
import type { Encryptor } from '../../src/main/services/localValues.ts';
import { emptyConnections } from '../../src/shared/realtime/request.ts';
import { emptyRequest, newFormRow, newRow } from '../../src/shared/requests.ts';
import { writeBackup } from '../../src/shared/transfer/backup.ts';
import { writeHtmlDocs } from '../../src/shared/transfer/htmlDocs.ts';
import { writePostman } from '../../src/shared/transfer/postmanExport.ts';
import { readImport } from '../../src/shared/transfer/readImport.ts';
import { Report } from '../../src/shared/transfer/report.ts';
import { newVariable } from '../../src/shared/transfer/tree.ts';
import { fakeEncryptor, temporaryDatabase } from './helpers.ts';

function computer(encryptor: Encryptor = fakeEncryptor) {
  const db = temporaryDatabase();
  const services = createServices(db, encryptor);
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  return { db, ...services, me: services.localActor, workspaceId };
}

const planted = ['TYPED-TOKEN', 'SECRET-VARIABLE', 'OWN-VALUE', 'COOKIE-VALUE', '/private/folder'];

/** A project with something private in every place that can hold it. */
async function withProject() {
  const a = computer();
  const { library, variables, localValues, me } = a;
  const shop = library.createProject(a.workspaceId, 'Shop', me);
  const folder = library.createFolder(shop.id, null, 'Users', me);
  const [secretId, fileId] = [crypto.randomUUID(), crypto.randomUUID()];
  await localValues.setSecret(secretId, 'auth', 'TYPED-TOKEN');
  localValues.setFilePath(fileId, '/private/folder/a.png');
  const file = { fileId, fileName: 'a.png' };
  const content = {
    ...emptyRequest(),
    method: 'POST',
    url: 'http://localhost/{{key}}?q={{plain}}',
    params: [newRow('q', '{{plain}}')],
    body: {
      type: 'form-data' as const,
      rows: [{ ...newFormRow('f'), kind: 'file' as const, file }],
    },
    auth: { type: 'bearer' as const, token: { text: '', secretId } },
  };
  const place = { projectId: shop.id, folderId: folder.id };
  const request = library.createRequest(place, 'List', content, me);
  const headers: [string, string][] = [['Set-Cookie', 'sid=COOKIE-VALUE']];
  const response = { status: 200, statusText: 'OK', headers, body: Buffer.from([0, 255]) };
  library.createExample(request.id, 'Binary', content, response, me);
  library.createDocument(shop.id, 'Guide', `[List](request:${request.id})`, me);
  const inProject = { projectId: shop.id, environmentId: null };
  await variables.create(inProject, { key: 'key', value: 'SECRET-VARIABLE', isSecret: true }, me);
  const plain = { key: 'plain', value: 'shared', isSecret: false };
  const { id } = await variables.create(inProject, plain, me);
  await variables.setLocal(id, 'OWN-VALUE');
  const environment = library.createEnvironment(shop.id, 'Test', me);
  const inside = { projectId: null, environmentId: environment.id };
  await variables.create(inside, { key: 'x', value: '1', isSecret: false }, me);
  a.db.prepare(`UPDATE requests SET test_script = 'let a;' WHERE id = ?`).run(request.id);
  return { ...a, shop, request, content };
}

const read = (text: string) => {
  const imported = readImport(text);
  if (imported.kind !== 'project') throw new Error('This is not a project.');
  return imported;
};

describe('exports', () => {
  it('hold nothing private unless the user asks for it', async () => {
    const { transfer, shop } = await withProject();
    const { tree, secrets } = await transfer.read(shop.id, false);
    const files = [
      writeBackup(tree, null, new Date()),
      writePostman(tree, secrets, new Report()),
      writeHtmlDocs(tree),
    ];
    for (const text of files) {
      expect(text).toContain('Shop');
      for (const value of planted) expect(text).not.toContain(value);
    }
  });

  it('never hold a file path, even with secrets', async () => {
    const { transfer, shop } = await withProject();
    const { tree, secrets } = await transfer.read(shop.id, true);
    const text = writeBackup(tree, secrets, new Date());
    for (const value of planted.slice(0, 4)) expect(text).toContain(value);
    expect(text).not.toContain('/private/folder');
  });
});

describe('a backup on another computer', () => {
  it('brings back everything, with secrets encrypted there', async () => {
    const { transfer, shop } = await withProject();
    const { tree, secrets } = await transfer.read(shop.id, true);
    const { project, secrets: found } = read(writeBackup(tree, secrets, new Date()));

    const b = computer();
    const { id } = await b.transfer.addProject(b.workspaceId, project, found, b.me);
    const again = await b.transfer.read(id, true);
    expect([...again.secrets.values()]).toEqual(['TYPED-TOKEN']);
    expect(again.tree.variables).toEqual(tree.variables);
    expect(again.tree.environments).toEqual(tree.environments);
    const all = b.library.getAll();
    expect(all.documents[0]?.content).toBe(`[List](request:${all.requests[0]?.id})`);
    const [folder] = again.tree.items;
    const list = folder?.type === 'folder' ? folder.items[0] : undefined;
    expect(list).toMatchObject({
      name: 'List',
      scripts: { test: 'let a;' },
      examples: [{ name: 'Binary', body: Buffer.from([0, 255]).toString('base64') }],
    });
    // In the records, only encrypted storage may hold them.
    const stored = JSON.stringify(all);
    expect(stored).not.toContain('TYPED-TOKEN');
    expect(stored).not.toContain('SECRET-VARIABLE');
  });

  it('says what is missing if it was made without secrets', async () => {
    const { transfer, shop } = await withProject();
    const { tree } = await transfer.read(shop.id, false);
    const { report } = read(writeBackup(tree, null, new Date()));
    expect(report.map((entry) => entry.message).join('\n')).toMatch(
      /“key”[^]*files in requests[^]*passwords and tokens/i,
    );
  });

  it('is added whole or not at all', async () => {
    const { transfer, shop } = await withProject();
    const { tree, secrets } = await transfer.read(shop.id, true);
    const locked = computer({ ...fakeEncryptor, isAvailable: () => Promise.resolve(false) });
    const add = (changed = tree) =>
      locked.transfer.addProject(locked.workspaceId, changed, secrets, locked.me);
    await expect(add()).rejects.toThrow('secure storage');

    const broken = { ...tree, documents: [{ name: '', content: 'no name' }] };
    const b = computer();
    await expect(b.transfer.addProject(b.workspaceId, broken, secrets, b.me)).rejects.toThrow();
    for (const { library, db } of [locked, b]) {
      expect(library.getAll().projects).toEqual([]);
      expect(db.prepare('SELECT count(*) FROM local_values').pluck().get()).toBe(0);
    }
  });
});

it('imports global variables without replacing those in use', async () => {
  const { transfer, variables, library, me } = computer();
  const global = { projectId: null, environmentId: null };
  await variables.create(global, { key: 'a', value: 'mine', isSecret: false }, me);
  const count = await transfer.addGlobals(
    [newVariable('a', 'theirs'), newVariable('b', 'hidden', true)],
    me,
  );
  expect(count).toBe(1);
  const all = library.getAll().variables;
  expect(all.map((v) => [v.key, v.value, v.enabled])).toEqual([
    ['a', 'mine', true],
    ['a', 'theirs', false],
    ['b', '', true],
  ]);
  expect(await variables.reveal(all[2]?.id ?? '')).toBe('hidden');
});

it('keeps the auth payload of Socket.IO out of a backup, unless the user asks', async () => {
  const [a, b] = [computer(), computer()];
  const project = a.library.createProject(a.workspaceId, 'Chat', a.me);
  const secretId = crypto.randomUUID();
  await a.localValues.setSecret(secretId, 'auth', '{"token": "TYPED-PAYLOAD"}');
  const authPayload = { text: '{"token": ""}', secretId };
  const connection = { ...emptyConnections.socketio, authPayload };
  const content = { ...emptyRequest('socketio'), connection };
  a.library.createRequest({ projectId: project.id, folderId: null }, 'Join', content, a.me);

  const without = await a.transfer.read(project.id, false);
  expect(writeBackup(without.tree, null, new Date())).not.toContain('TYPED-PAYLOAD');
  const { tree, secrets } = await a.transfer.read(project.id, true);
  const found = read(writeBackup(tree, secrets, new Date()));
  await b.transfer.addProject(b.workspaceId, found.project, found.secrets, b.me);
  const [restored] = b.library.getAll().requests;
  if (restored?.connection.type !== 'socketio') throw new Error('Wrong type');
  const { text, secretId: newId } = restored.connection.authPayload;
  expect(text).toBe('{"token": ""}');
  expect(newId).not.toBe(secretId);
  expect(await b.localValues.getSecret(newId ?? '', 'auth')).toBe('{"token": "TYPED-PAYLOAD"}');
});

it('keeps scripts when a project is duplicated', async () => {
  const { library, transfer, shop, me } = await withProject();
  const { id } = library.duplicate({ type: 'project', id: shop.id }, me);
  expect(JSON.stringify((await transfer.read(id, false)).tree.items)).toContain('let a;');
});

it('leaves secrets out of generated code unless the user asks', async () => {
  const a = await withProject();
  const input = {
    request: { ...a.content, headers: [newRow('X-Missing', '{{nope}}')] },
    requestId: a.request.id,
    projectId: null,
    target: 'curl' as const,
  };
  const without = await generateCode(a, { ...input, withSecrets: false });
  expect(without.code).toContain(`'http://localhost/{{key}}?q=OWN-VALUE'`);
  expect(without.code).toContain('Bearer {{token}}');
  expect(without.code).not.toMatch(/SECRET-VARIABLE|TYPED-TOKEN|\/private/);
  expect(without.notes.join('\n')).toMatch(/Secrets are left out[^]*nope/);
  const { code } = await generateCode(a, { ...input, withSecrets: true });
  expect(code).toContain('SECRET-VARIABLE');
  expect(code).toContain('Bearer TYPED-TOKEN');
  const request = { ...input.request, url: 'ftp://x' };
  await expect(generateCode(a, { ...input, request, withSecrets: false })).rejects.toThrow('ftp');
});
