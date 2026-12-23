import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import { createNetwork } from '../../src/main/http/network.ts';
import { OAuthService } from '../../src/main/http/oauth.ts';
import { RunnerService } from '../../src/main/http/runner.ts';
import { HttpService } from '../../src/main/http/service.ts';
import { openDatabase } from '../../src/main/db/database.ts';
import { migrations } from '../../src/main/db/migrations.ts';
import { createServices, type Services } from '../../src/main/services/index.ts';
import { readDataFile } from '../../src/shared/dataFile.ts';
import type { AppEvent } from '../../src/shared/ipc.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import type { RunOptions } from '../../src/shared/runner.ts';
import { noScripts } from '../../src/shared/transfer/tree.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';
import { readAll, startHttp } from './httpServers.ts';
import { createProject, join as joinProject, startUser, until } from './lanHelpers.ts';
import { newSession } from './scriptSession.ts';

function toolsFor(services: Services) {
  const { settings, localValues } = services;
  const bodies = new BodyStore(join(temporaryFolder(), 'bodies'));
  const network = createNetwork(settings, localValues, () => Promise.resolve('DIRECT'), 'Test/1');
  const openBrowser = () => Promise.resolve();
  const oauth = new OAuthService({ services, network, bodies, openBrowser });
  return { services, network, bodies, oauth, newSession };
}

function setUp(services = createServices(temporaryDatabase(), fakeEncryptor)) {
  const { library, localActor: me, settings } = services;
  const tools = toolsFor(services);
  const http = new HttpService(tools);
  const runner = new RunnerService(tools);
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  const events: AppEvent[] = [];
  services.events.subscribe((event) => events.push(event));

  const ask = (requestId: string, changes: Partial<RequestContent> = {}) => {
    const record = library.getAll().requests.find(({ id }) => id === requestId);
    if (!record) throw new Error('No such request');
    const { name, projectId } = record;
    const request = { ...emptyRequest(), ...pickContent(record), ...changes };
    const ids = { sendId: crypto.randomUUID(), tabId: crypto.randomUUID() };
    return http.send({ ...ids, workspaceId, requestId, projectId, name, request });
  };
  const send = async (requestId: string, changes: Partial<RequestContent> = {}) => {
    const answer = await ask(requestId, changes);
    if (answer.status !== 'sent') throw new Error('Asked for approval');
    const { result } = answer;
    const { report, outcome } = result;
    return {
      ...result,
      tests: report.tests.map(({ name, status }) => `${status} ${name}`),
      logs: report.logs.map(({ text }) => text),
      failure: outcome.ok ? undefined : outcome.failure,
    };
  };
  const updatesOf = (runId: string) =>
    events.flatMap((e) => (e.type === 'run' && e.runId === runId ? [e] : []));
  const run = async (options: Partial<RunOptions> & Pick<RunOptions, 'item'>) => {
    const runId = crypto.randomUUID();
    const requestIds = library.requestsIn(options.item).requests.map(({ request }) => request.id);
    const answer = runner.start(runId, {
      ...{ requestIds, iterations: 1, delayMs: 0, stopOnFailure: false, dataId: null },
      ...options,
    });
    const updates = () => updatesOf(runId);
    if (answer.status !== 'started') throw new Error('Asked for approval');
    await until(() => (updates().at(-1)?.state ?? 'running') !== 'running');
    return {
      runId,
      state: updates().at(-1)?.state,
      results: updates().flatMap(({ results }) => results),
    };
  };
  const environment = (projectId: string) => {
    const { id } = library.createEnvironment(projectId, 'Test', me);
    settings.update({ activeEnvironments: { [projectId]: id } });
    return id;
  };
  return {
    services,
    library,
    me,
    workspaceId,
    http,
    runner,
    ask,
    send,
    run,
    updatesOf,
    environment,
  };
}

const pickContent = (record: RequestContent) => {
  const fields = Object.keys(emptyRequest()) as (keyof RequestContent)[];
  return Object.fromEntries(fields.map((field) => [field, record[field]]));
};

/** Answers with what it received, and a token. */
async function startEcho() {
  const seen: { method: string; url: string; headers: object; body: string }[] = [];
  const url = await startHttp((request, response) => {
    void readAll(request).then((body) => {
      const { method = '', url = '', headers } = request;
      seen.push({ method, url, headers, body: String(body) });
      response.writeHead(url.startsWith('/bad') ? 500 : 200, {
        'Content-Type': 'application/json',
      });
      response.end(JSON.stringify({ token: 'tok-12345', url }));
    });
  });
  return { url, seen };
}

/** Project → folder → request, where each has both scripts. */
async function nested(app = setUp()) {
  const { library, workspaceId, me } = app;
  const { url, seen } = await startEcho();
  const project = library.createProject(workspaceId, 'Shop', me);
  const folder = library.createFolder(project.id, null, 'Pets', me);
  const inner = library.createFolder(project.id, folder.id, 'Dogs', me);
  const { edits } = app.services;
  const both = (name: string) => ({
    preRequestScript: `console.log('before ${name}');`,
    testScript: `console.log('after ${name}');`,
  });
  for (const [type, id, name] of [
    ['project', project.id, 'project'],
    ['folder', folder.id, 'folder'],
    ['folder', inner.id, 'inner'],
  ] as const) {
    const item = { type, id } as const;
    await edits.apply({ kind: 'updateScripts', item, base: 1, changes: both(name) }, me);
  }
  const place = { projectId: project.id, folderId: inner.id };
  const content = { ...emptyRequest(), url: `${url}/a`, ...both('request') };
  const [made] = await edits.apply({ kind: 'createRequest', ...place, name: 'List', content }, me);
  return { ...app, project, folder, inner, requestId: made?.id ?? '', url, seen };
}

describe('scripts around a request', () => {
  it('run from the project down to the request, before and after it', async () => {
    const { send, requestId } = await nested();
    const names = ['project', 'folder', 'inner', 'request'];
    expect((await send(requestId)).logs).toEqual([
      ...names.map((name) => `before ${name}`),
      ...names.map((name) => `after ${name}`),
    ]);
  });

  it('change the request, and use the highest priority value of a variable', async () => {
    const { send, requestId, seen, project, services, me, environment } = await nested();
    const environmentId = environment(project.id);
    const { variables } = services;
    const add = (owner: object, value: string) =>
      variables.create(
        { projectId: null, environmentId: null, ...owner },
        { key: 'who', value, isSecret: false },
        me,
      );
    const url = `${(await startEcho()).url}/{{who}}`;
    const pathOf = async (script: string) => {
      const { exchanges } = await send(requestId, { url, preRequestScript: script });
      return new URL(exchanges[0]?.url ?? '').pathname;
    };
    await add({}, 'global');
    expect(await pathOf('')).toBe('/global');
    await add({ projectId: project.id }, 'project');
    expect(await pathOf('')).toBe('/project');
    await add({ environmentId }, 'environment');
    expect(await pathOf('')).toBe('/environment');
    expect(await pathOf(`pm.variables.set('who', 'local');`)).toBe('/local');
    // Local values are gone with the next send.
    expect(await pathOf('')).toBe('/environment');

    await send(requestId, {
      headers: [newRow('Old', '1')],
      preRequestScript: `
        pm.request.method = 'PUT';
        pm.request.headers.remove('Old');
        pm.request.headers.add({ key: 'X-Who', value: '{{who}}' });
        pm.request.body.update('{"a":"{{who}}"}');`,
    });
    expect(seen.at(-1)).toMatchObject({
      method: 'PUT',
      headers: { 'x-who': 'environment', 'content-type': expect.stringContaining('json') },
      body: '{"a":"environment"}',
    });
    expect(seen.at(-1)?.headers).not.toHaveProperty('old');
  });

  it('report tests, and what was really sent', async () => {
    const { send, requestId } = await nested();
    const { tests, report } = await send(requestId, {
      testScript: `
        pm.test('ok', () => pm.response.to.have.status(200));
        pm.test('sent', () => pm.expect(pm.request.headers.get('host')).to.include('127.0.0.1'));
        pm.test('wrong', () => pm.expect(pm.response.json().url).to.eql('/b'));
        throw new Error('stop');`,
    });
    expect(tests).toEqual(['passed ok', 'passed sent', 'failed wrong']);
    expect(report.tests[0]?.source).toBe('List · Test script');
    expect(report.errors).toEqual([{ source: 'List · Test script', message: 'stop (line 5)' }]);
  });

  it('do not send if a script before it fails', async () => {
    const { send, requestId, seen } = await nested();
    const { failure, logs } = await send(requestId, { preRequestScript: 'nope();' });
    expect(failure).toMatchObject({ kind: 'script', detail: expect.stringContaining('nope') });
    expect(logs).toContain('before inner');
    expect(seen).toHaveLength(0);
  });
});

describe('variables that scripts set', () => {
  it('stay on this computer and do not change the project', async () => {
    const { send, requestId, project, services, me, environment, library } = await nested();
    const environmentId = environment(project.id);
    const owner = { projectId: null, environmentId };
    const known = await services.variables.create(
      owner,
      { key: 'page', value: '1', isSecret: false },
      me,
    );
    const before = JSON.stringify(library.getAll().variables);
    await send(requestId, {
      testScript: `
        pm.environment.set('page', 2);
        pm.environment.set('token', pm.response.json().token);
        pm.collectionVariables.set('last', pm.response.code);`,
    });
    const after = library.getAll();
    expect(JSON.stringify(after.variables)).toBe(before);
    expect(after.localVariables).toEqual([{ variableId: known.id, kind: 'plain', value: '2' }]);
    // What looks like a secret is encrypted, and its value is not told.
    expect(after.scriptVariables).toEqual([
      { ownerId: project.id, key: 'last', value: '200' },
      { ownerId: environmentId, key: 'token', value: null },
    ]);

    const next = await send(requestId, {
      headers: [newRow('X-Token', '{{token}}')],
      testScript: `console.log(pm.environment.get('token'), pm.environment.get('page'));
        pm.environment.unset('page'); pm.environment.unset('token');`,
    });
    expect(next.logs.at(-1)).toBe('•••••• 2');
    expect(JSON.stringify(next.exchanges)).not.toContain('tok-12345');
    expect(library.getAll().localVariables).toEqual([]);
    expect(library.getAll().scriptVariables).toHaveLength(1);
  });

  it('never show a secret in the console, tests or errors', async () => {
    const { send, requestId, project, services, me } = await nested();
    const owner = { projectId: project.id, environmentId: null };
    const secret = { key: 'pin', value: 'hunter2-secret', isSecret: true };
    await services.variables.create(owner, secret, me);
    const result = await send(requestId, {
      preRequestScript: `pm.request.headers.add({ key: 'X', value: pm.variables.get('pin') });`,
      testScript: `const pin = pm.variables.get('pin');
        console.log(pin); pm.test(pin, () => { throw new Error(pin); }); throw new Error(pin);`,
    });
    const { outcome, ...shown } = result;
    expect(outcome.ok).toBe(true);
    expect(JSON.stringify(shown)).not.toContain('hunter2');
    const [entry] = services.history.list(project.workspaceId, '');
    expect(JSON.stringify(entry)).not.toContain('hunter2');
  });
});

describe('approval', () => {
  it('is needed for imported scripts, and again after they change', async () => {
    const app = setUp();
    const { services, workspaceId, me, ask, send, library } = app;
    const { url } = await startEcho();
    const content = { ...emptyRequest(), url };
    const tree = {
      ...{ name: 'Imported', description: '', auth: { type: 'none' as const }, variables: [] },
      ...{ scripts: { preRequest: '', test: 'console.log(1)' }, environments: [], documents: [] },
      items: [
        {
          ...{ type: 'request' as const, id: crypto.randomUUID(), name: 'A', content },
          ...{ scripts: { ...noScripts, preRequest: 'console.log(2)' }, examples: [] },
        },
      ],
    };
    const { id } = await services.transfer.addProject(workspaceId, tree, new Map(), me);
    const requestId = library.getAll().requests[0]?.id ?? '';
    const answer = await ask(requestId);
    if (answer.status !== 'approval') throw new Error('Did not ask');
    expect(answer.scripts).toMatchObject([
      { name: 'A', kind: 'preRequest', source: 'console.log(2)', previous: null, author: null },
      { name: 'Imported', kind: 'test', source: 'console.log(1)' },
    ]);
    // Editing one of them a little does not get around it.
    const edited = await ask(requestId, { preRequestScript: 'console.log(2);' });
    expect(edited.status === 'approval' && edited.scripts).toHaveLength(2);

    services.scriptTrust.approve(answer.scripts.map(({ source }) => source));
    expect((await send(requestId)).logs).toEqual(['2', '1']);
    // A copy has the same text.
    const copy = library.duplicate({ type: 'project', id }, me);
    const copied = library.requestsIn({ type: 'project', id: copy.id }).requests[0];
    expect((await send(copied?.request.id ?? '')).logs).toEqual(['2', '1']);

    const trusted = { ...tree, scripts: { ...noScripts, test: 'console.log(3)' } };
    const made = await services.transfer.addProject(workspaceId, trusted, new Map(), me, true);
    const item = { type: 'project' as const, id: made.id };
    const [first] = library.requestsIn(item).requests;
    expect((await send(first?.request.id ?? '')).logs).toEqual(['2', '3']);
  });

  it('is needed for what another person wrote, on both sides', async () => {
    const [ann, bob] = [await startUser('Ann'), await startUser('Bob')];
    const { url } = await startEcho();
    const project = createProject(ann);
    const [ref] = await ann.lan.edit({
      ...{ kind: 'createRequest', projectId: project.id, folderId: null, name: 'List' },
      content: { ...emptyRequest(), url, testScript: 'console.log("ann");' },
    });
    const id = ref?.id ?? '';
    const [atAnn, atBob] = [setUp(ann.services), setUp(bob.services)];
    expect((await atAnn.send(id)).logs).toEqual(['ann']);

    await joinProject(ann, bob, project.id, 'editor');
    const first = await atBob.ask(id);
    if (first.status !== 'approval') throw new Error('Did not ask');
    expect(first.scripts).toMatchObject([{ author: ann.me.deviceId, previous: null }]);
    bob.services.scriptTrust.approve(first.scripts.map(({ source }) => source));
    expect((await atBob.send(id)).logs).toEqual(['ann']);

    // Bob changes it. His own computer trusts that, and Ann's asks and shows the difference.
    const base = bob.services.library.getAll().requests[0]?.revision ?? 0;
    const changes = { testScript: 'console.log("bob");' };
    await bob.lan.edit({ kind: 'updateRequest', id, base, changes });
    expect((await atBob.send(id)).logs).toEqual(['bob']);
    const second = await atAnn.ask(id);
    if (second.status !== 'approval') throw new Error('Did not ask');
    expect(second.scripts).toMatchObject([
      {
        ...{ author: bob.me.deviceId, name: 'List', source: 'console.log("bob");' },
        previous: 'console.log("ann");',
      },
    ]);

    // Scripts of the project itself travel too.
    const item = { type: 'project', id: project.id } as const;
    const revision = ann.services.library.getAll().projects[0]?.revision ?? 0;
    const script = { preRequestScript: 'console.log("project");' };
    await ann.lan.edit({ kind: 'updateScripts', item, base: revision, changes: script });
    await until(() => bob.services.library.getAll().projects[0]?.preRequestScript !== '');
    expect((await atBob.ask(id)).status).toBe('approval');
    expect(ann.services.sharedProjects.findSecrets(project.id)).toEqual([]);
    const typed = { testScript: `const password = 'hunter2';` };
    await ann.lan.edit({ kind: 'updateScripts', item, base: revision + 1, changes: typed });
    expect(ann.services.sharedProjects.findSecrets(project.id)).toMatchObject([
      { name: 'Shop', places: ['Test script'] },
    ]);
  });

  it('covers scripts that were imported before scripts could run', () => {
    const folder = temporaryFolder();
    const old = openDatabase(folder, migrations.slice(0, 4));
    // The services of today need the tables of today, so this is written directly.
    const [workspaceId, id] = [crypto.randomUUID(), crypto.randomUUID()];
    const fields = 'id, created_at, updated_at, updated_by, revision, position, name';
    old
      .prepare(`INSERT INTO workspaces (${fields}) VALUES (?, 1, 1, ?, 1, 1, 'Mine')`)
      .run(workspaceId, workspaceId);
    old
      .prepare(
        `INSERT INTO projects (${fields}, workspace_id)
         VALUES (?, 1, 1, ?, 1, 1, 'Imported', ?)`,
      )
      .run(id, id, workspaceId);
    old.prepare('UPDATE projects SET test_script = ?').run('console.log(1)');
    // As that version wrote it: without scripts, and without a type.
    const { testScript, preRequestScript, ...newer } = emptyRequest();
    const { connection, messages, listeners, ...content } = newer;
    expect([testScript, preRequestScript, connection.type]).toEqual(['', '', 'http']);
    expect([messages, listeners]).toEqual([[], []]);
    old
      .prepare(
        `INSERT INTO history (id, created_at, updated_at, updated_by, revision, workspace_id, method, url, request)
         VALUES (?, 1, 1, 'me', 1, ?, 'GET', 'http://h/', ?)`,
      )
      .run(crypto.randomUUID(), workspaceId, JSON.stringify(content));
    old.close();

    const {
      library,
      scriptTrust,
      history: kept,
    } = createServices(temporaryDatabase(folder), fakeEncryptor);
    const request = { id: null, name: 'New', preRequestScript: '', testScript: 'console.log(2)' };
    const { test } = library.scriptsFor(request, { projectId: id, folderId: null });
    expect(scriptTrust.toApprove(test)).toMatchObject([{ name: 'Imported' }]);
    const [entry] = kept.list(workspaceId, '');
    expect(kept.get(entry?.id ?? '').request).toEqual(emptyRequest());
  });
});

describe('the runner', () => {
  it('goes through a folder in order, once for each row of a file', async () => {
    const app = await nested();
    const { library, me, project, folder, runner, run, url, seen } = app;
    const add = (folderId: string | null, name: string, content: Partial<RequestContent>) =>
      library.createRequest(
        { projectId: project.id, folderId },
        name,
        { ...emptyRequest(), url: `${url}/${name}/{{id}}`, ...content },
        me,
      );
    add(folder.id, 'last', {});
    add(null, 'outside', {});
    const data = readDataFile('id\n7\n8', false);
    const { dataId, rows, rowCount } = runner.addData('ids.csv', data);
    expect([rows, rowCount]).toEqual([[['7'], ['8']], 2]);
    const item = { type: 'folder', id: folder.id } as const;
    const { state, results, runId } = await run({ item, dataId, iterations: 3 });
    expect(state).toBe('done');
    expect(seen.map((s) => s.url)).toEqual(['/a', '/last/7', '/a', '/last/8', '/a', '/last/8']);
    expect(results.map(({ name, iteration }) => `${name} ${iteration}`)).toEqual(
      [1, 2, 3].flatMap((iteration) => [`List ${iteration}`, `last ${iteration}`]),
    );
    expect(results[0]?.path).toEqual(['Dogs']);
    expect(runner.write(runId, 'csv').text.split('\r\n')).toHaveLength(8);
    runner.release(runId);
    expect(() => runner.write(runId, 'csv')).toThrow('gone');
  });

  it('leaves out what is connected instead of sent, and says so', async () => {
    const { library, me, folder, project, runner, run, seen } = await nested();
    const place = { projectId: project.id, folderId: folder.id };
    const live = { ...emptyRequest('websocket'), url: 'ws://h/', testScript: 'nonsense(' };
    library.createRequest(place, 'Chat', live, me);
    const item = { type: 'folder', id: folder.id } as const;
    const { state, results, runId } = await run({ item });
    expect(state).toBe('done');
    expect(seen).toHaveLength(1);
    expect(results[1]).toMatchObject({ name: 'Chat', method: 'WS', isFailed: false });
    expect(results[1]?.skipped).toContain('WebSocket requests are not part of a run');
    expect(runner.write(runId, 'csv').text).toContain('Skipped');
    expect(runner.write(runId, 'json').text).toContain('"skippedRequests": 1');
  });

  it('keeps local variables for the whole run, and data below them', async () => {
    const { library, me, workspaceId, run, runner, services } = setUp();
    const { url, seen } = await startEcho();
    const project = library.createProject(workspaceId, 'Shop', me);
    const place = { projectId: project.id, folderId: null };
    const content = {
      ...emptyRequest(),
      url: `${url}/{{n}}/{{count}}`,
      preRequestScript: `
        pm.variables.set('count', Number(pm.variables.get('count') || 0) + 1);
        if (pm.info.iteration === 1) pm.variables.set('n', 'local');
        console.log(typeof pm.iterationData.get('n'), pm.info.iterationCount);`,
    };
    await services.edits.apply({ kind: 'createRequest', ...place, name: 'A', content }, me);
    await services.variables.create(
      { projectId: project.id, environmentId: null },
      { key: 'n', value: 'project', isSecret: false },
      me,
    );
    const { dataId } = runner.addData('n.json', readDataFile('[{"n":5}]', true));
    const item = { type: 'project', id: project.id } as const;
    const { results } = await run({ item, dataId, iterations: 2 });
    expect(seen.map((s) => s.url)).toEqual(['/5/1', '/local/2']);
    expect(results[0]?.report.logs[0]?.text).toBe('number 2');
  });

  it('stops at a failure if asked, and when told to', async () => {
    const { library, me, workspaceId, run, runner, updatesOf } = setUp();
    const { url } = await startEcho();
    const project = library.createProject(workspaceId, 'Shop', me);
    const add = (name: string, content: Partial<RequestContent>) =>
      library.createRequest(
        { projectId: project.id, folderId: null },
        name,
        { ...emptyRequest(), url, ...content },
        me,
      );
    // An error status alone is an answer like any other.
    const first = add('A', { url: `${url}/bad` });
    const failing = add('B', { url: 'http://127.0.0.1:1' });
    add('C', {});
    const item = { type: 'project', id: project.id } as const;
    const stopped = await run({ item, stopOnFailure: true });
    expect(stopped.state).toBe('stopped');
    expect(stopped.results.map(({ isFailed }) => isFailed)).toEqual([false, true]);
    expect(stopped.results[1]?.error).toContain('refused');
    expect((await run({ item })).results).toHaveLength(3);
    expect((await run({ item, requestIds: [failing.id] })).results).toHaveLength(1);
    await expect(run({ item, iterations: 50_000 })).rejects.toThrow('150,000');

    const runId = crypto.randomUUID();
    const options = { item, iterations: 1, delayMs: 60_000, stopOnFailure: false, dataId: null };
    runner.start(runId, { ...options, requestIds: [failing.id, project.id, first.id] });
    await until(() => updatesOf(runId).some(({ results }) => results.length > 0));
    runner.stop(runId);
    await until(() => updatesOf(runId).at(-1)?.state === 'stopped');
  });
});
