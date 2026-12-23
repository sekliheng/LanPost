import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/main/db/database.ts';
import { migrations } from '../../src/main/db/migrations.ts';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import { MASK } from '../../src/main/http/mask.ts';
import { createNetwork } from '../../src/main/http/network.ts';
import { OAuthService } from '../../src/main/http/oauth.ts';
import { HttpService } from '../../src/main/http/service.ts';
import { createServices } from '../../src/main/services/index.ts';
import { AUTH_FIELD } from '../../src/main/services/localValues.ts';
import { emptyAuth, type Auth, type OAuth2, type SecretText } from '../../src/shared/auth.ts';
import type { Cookie } from '../../src/shared/cookies.ts';
import { emptyRequest, newRow, type RequestContent } from '../../src/shared/requests.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';
import { newSession } from './scriptSession.ts';
import { readAll, startHttp } from './httpServers.ts';

const SECRET = 'hunter2/+ "x"';

function setUp(encryptor = fakeEncryptor) {
  const folder = temporaryFolder();
  const db = temporaryDatabase(folder);
  const services = createServices(db, encryptor);
  const { library, variables, settings, localValues, localActor: me } = services;
  const bodies = new BodyStore(join(folder, 'bodies'));
  const direct = () => Promise.resolve('DIRECT');
  const network = createNetwork(settings, localValues, direct, 'Test/1');
  const opened: string[] = [];
  /** Replaced by tests that sign in. */
  const browser: { open: (url: string) => Promise<void> } = { open: () => Promise.resolve() };
  const openBrowser = (url: string) => {
    opened.push(url);
    return browser.open(url);
  };
  const oauth = new OAuthService({ services, network, bodies, openBrowser });
  const service = new HttpService({ services, network, bodies, oauth, newSession });
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  const project = library.createProject(workspaceId, 'Shop', me);

  const variable = async (
    key: string,
    value: string,
    options: { environmentId?: string; isGlobal?: boolean; isSecret?: boolean } = {},
  ) => {
    const owner = {
      projectId: options.isGlobal ? null : project.id,
      environmentId: options.environmentId ?? null,
    };
    const fields = { key, value, isSecret: options.isSecret ?? false };
    return (await variables.create(owner, fields, me)).id;
  };
  const secret = async (value: string): Promise<SecretText> => {
    const secretId = crypto.randomUUID();
    await localValues.setSecret(secretId, AUTH_FIELD, value);
    return { text: '', secretId };
  };
  const send = async (request: Partial<RequestContent>, requestId: string | null = null) => {
    const answer = await service.send({
      sendId: crypto.randomUUID(),
      tabId: crypto.randomUUID(),
      workspaceId,
      requestId,
      projectId: project.id,
      name: 'Test',
      request: { ...emptyRequest(), ...request },
    });
    if (answer.status !== 'sent') throw new Error('Expected no scripts to approve');
    const { result } = answer;
    const { outcome } = result;
    return {
      ...result,
      text: outcome.ok ? Buffer.from(outcome.response.body).toString() : '',
      failure: outcome.ok ? undefined : outcome.failure,
    };
  };
  /** Everything in the data folder, as it is on disk. */
  const onDisk = () =>
    Buffer.concat(
      readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(folder, entry.name))),
    );
  return {
    ...{ folder, db, services, library, variables, settings, localValues, me, oauth, browser },
    ...{ opened, workspaceId, project, variable, secret, send, onDisk },
  };
}

/** Answers with what it received. */
const startEcho = () =>
  startHttp((request, response) => {
    void readAll(request).then((body) =>
      response.end(
        JSON.stringify({ url: request.url, headers: request.headers, body: String(body) }),
      ),
    );
  });

interface Echo {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}
const echoOf = ({ text }: { text: string }) => JSON.parse(text) as Echo;

describe('variables when sending', () => {
  it('reach a different address when the environment changes', async () => {
    const { library, project, me, variable, settings, send } = setUp();
    const [one, two] = await Promise.all(
      ['one', 'two'].map((name) => startHttp((_request, response) => response.end(name))),
    );
    const dev = library.createEnvironment(project.id, 'Dev', me);
    const live = library.createEnvironment(project.id, 'Live', me);
    await variable('base', one ?? '', { environmentId: dev.id });
    await variable('base', two ?? '', { environmentId: live.id });

    expect((await send({ url: '{{base}}/x' })).failure?.title).toMatch(/“base” is not defined/);
    settings.update({ activeEnvironments: { [project.id]: dev.id } });
    expect((await send({ url: '{{base}}/x' })).text).toBe('one');
    settings.update({ activeEnvironments: { [project.id]: live.id } });
    expect((await send({ url: '{{base}}/x' })).text).toBe('two');
  });

  it('prefer this computer’s own value, which is not in the record', async () => {
    const { variables, variable, send, library } = setUp();
    const url = await startEcho();
    const id = await variable('who', 'shared');
    await variables.setLocal(id, 'mine');
    const request = { url, headers: [newRow('X-Who', '{{who}}')] };
    expect(echoOf(await send(request)).headers['x-who']).toBe('mine');
    expect(library.getAll().variables.find((v) => v.id === id)?.value).toBe('shared');
    await variables.setLocal(id, null);
    expect(echoOf(await send(request)).headers['x-who']).toBe('shared');
  });
});

describe('secrets', () => {
  it('leave the record and never reach the disk as plain text', async () => {
    const { variables, variable, secret, library, project, me, send, onDisk, services } = setUp();
    const url = await startEcho();
    const id = await variable('later', SECRET);
    expect(onDisk().includes(SECRET)).toBe(true);
    await variables.setSecret(id, true, me);
    await variable('token', SECRET, { isSecret: true });
    const auth: Auth = { type: 'basic', username: 'ann', password: await secret(SECRET) };
    library.updateAuth({ type: 'project', id: project.id }, auth, me);
    const body = { type: 'raw', language: 'text', text: '{{later}}' } as const;
    const result = await send({ url: `${url}/?k={{token}}`, method: 'POST', body });
    expect(echoOf(result).body).toBe(SECRET);

    expect(await variables.reveal(id)).toBe(SECRET);
    services.localValues.removeUnusedSecrets();
    expect(library.getAll().variables.map((v) => v.value)).toEqual(['', '']);
    expect(JSON.stringify(library.getAll())).not.toContain('hunter2');
  });

  it('are gone from the file after a variable becomes secret', async () => {
    const { db, variables, variable, me, onDisk } = setUp();
    const id = await variable('later', SECRET);
    await variables.setSecret(id, true, me);
    db.pragma('wal_checkpoint(TRUNCATE)');
    expect(onDisk().includes('hunter2')).toBe(false);
  });

  it('are hidden in the console, the history and errors, but are sent', async () => {
    const { variable, secret, services, send, workspaceId } = setUp();
    const url = await startEcho();
    await variable('token', SECRET, { isSecret: true });
    const auth: Auth = { type: 'basic', username: 'ann', password: await secret('p4ss') };
    const body = {
      type: 'urlencoded' as const,
      rows: [newRow('a', '{{token}}'), newRow('b', 'visible')],
    };
    const headers = [newRow('X-Token', '{{token}}')];
    const result = await send({ url: `${url}/{{token}}?q={{token}}`, auth, headers, body });
    const echo = echoOf(result);
    expect(echo.headers['x-token']).toBe(SECRET);
    expect(echo.headers.authorization).toBe(`Basic ${Buffer.from('ann:p4ss').toString('base64')}`);
    expect(new URLSearchParams(echo.body).get('a')).toBe(SECRET);

    const shown = JSON.stringify(result.exchanges);
    expect(shown).not.toContain('hunter2');
    expect(shown).not.toContain(Buffer.from('ann:p4ss').toString('base64'));
    expect(result.exchanges[0]?.requestBody).toBe(`a=${MASK}&b=visible`);
    const [entry] = services.history.list(workspaceId, '');
    expect(entry?.url).toBe(`${url}/${MASK}?q=${MASK}`);
    expect(JSON.stringify(services.history.get(entry?.id ?? ''))).not.toMatch(/hunter2|p4ss/);

    await variable('host', 'hunter2.invalid', { isSecret: true });
    const failed = await send({ url: 'http://{{host}}' });
    expect(JSON.stringify(failed)).not.toContain('hunter2');
  });

  it('say so when this computer has no value', async () => {
    const { variable, variables, send } = setUp();
    const id = await variable('token', 'x', { isSecret: true });
    await variables.setLocal(id, '');
    const { failure } = await send({ url: 'http://127.0.0.1:1/{{token}}' });
    expect(failure?.title).toMatch(/“token” has no value on this computer/);
    const auth: Auth = {
      type: 'bearer',
      token: { text: '', secretId: crypto.randomUUID() },
    };
    expect((await send({ url: 'http://127.0.0.1:1', auth })).failure?.title).toMatch(
      /does not have the token/,
    );
  });

  it('are not saved, and stay unchanged, when encryption is unavailable', async () => {
    const isAvailable = () => Promise.resolve(false);
    const { variable, variables, library, me } = setUp({ ...fakeEncryptor, isAvailable });
    const id = await variable('a', 'plain');
    await expect(variables.setSecret(id, true, me)).rejects.toThrow(/not saved/);
    expect(library.getAll().variables[0]).toMatchObject({ value: 'plain', isSecret: false });
  });

  it('that nothing uses any more are removed', async () => {
    const { localValues, secret, library, project, me, settings } = setUp();
    const [used, unused] = [await secret('a'), await secret('b')];
    await settings.setSecret({ kind: 'proxy' }, 'c');
    const auth: Auth = { type: 'bearer', token: used };
    library.updateAuth({ type: 'project', id: project.id }, auth, me);
    localValues.removeUnusedSecrets();
    expect(await localValues.getSecret(used.secretId ?? '', AUTH_FIELD)).toBe('a');
    expect(await localValues.getSecret(unused.secretId ?? '', AUTH_FIELD)).toBeUndefined();
    expect(await settings.getSecret({ kind: 'proxy' })).toBe('c');
  });

  it('keep the last value when changes follow each other quickly', async () => {
    const encrypt = async (text: string) => {
      await new Promise((resolve) => setTimeout(resolve, text === 'first' ? 40 : 1));
      return fakeEncryptor.encrypt(text);
    };
    const { localValues } = setUp({ ...fakeEncryptor, encrypt });
    void localValues.setSecret('id', 'f', 'first');
    void localValues.setSecret('id', 'f', 'second');
    expect(await localValues.getSecret('id', 'f')).toBe('second');
    void localValues.setSecret('id', 'f', 'first');
    await localValues.remove('id', 'f');
    expect(await localValues.getSecret('id', 'f')).toBeUndefined();
  });
});

describe('environments', () => {
  it('are deleted, restored and copied with their variables and local values', async () => {
    const { library, project, me, variable, variables } = setUp();
    const environment = library.createEnvironment(project.id, 'Dev', me);
    await variable('token', SECRET, { environmentId: environment.id, isSecret: true });
    const names = () => library.getAll().environments.map((e) => e.name);

    const deleted = library.delete({ type: 'environment', id: environment.id }, me);
    expect([names(), library.getAll().variables]).toEqual([[], []]);
    library.restore(deleted, me);
    expect(names()).toEqual(['Dev']);

    const { id } = library.duplicate({ type: 'environment', id: environment.id }, me);
    expect(names()).toEqual(['Dev', 'Dev copy']);
    const copy = library.getAll().variables.find((v) => v.environmentId === id);
    expect(copy).toMatchObject({ key: 'token', isSecret: true, value: '' });
    expect(await variables.reveal(copy?.id ?? '')).toBe(SECRET);

    library.duplicate({ type: 'project', id: project.id }, me);
    expect(names()).toHaveLength(4);
    library.restore(library.delete({ type: 'project', id: project.id }, me), me);
    expect(library.getAll().variables).toHaveLength(4);
  });
});

describe('auth', () => {
  it('comes from the parents of a saved request, as header or query param', async () => {
    const { library, project, me, secret, send } = setUp();
    const url = await startEcho();
    const folder = library.createFolder(project.id, null, 'F', me);
    const place = { projectId: project.id, folderId: folder.id };
    const { id } = library.createRequest(place, 'R', emptyRequest(), me);
    const token = await secret('abc');
    library.updateAuth({ type: 'project', id: project.id }, { type: 'bearer', token }, me);
    expect(echoOf(await send({ url }, id)).headers.authorization).toBe('Bearer abc');

    const apikey: Auth = { ...emptyAuth.apikey, key: 'k', value: await secret('a&b'), in: 'query' };
    library.updateAuth({ type: 'folder', id: folder.id }, apikey, me);
    const echo = echoOf(await send({ url: `${url}/?a=1#f` }, id));
    expect(echo.url).toBe('/?a=1&k=a%26b');
    expect(echo.headers.authorization).toBeUndefined();

    const none = echoOf(await send({ url, auth: emptyAuth.none }, id));
    expect(none.url).toBe('/');
  });

  it('gives way to a header the user set, and stays with its own server', async () => {
    const { secret, send } = setUp();
    const target = await startEcho();
    const source = await startHttp((_request, response) => {
      response.writeHead(302, { Location: target }).end();
    });
    const auth: Auth = { ...emptyAuth.apikey, key: 'X-Key', value: await secret('abc') };
    expect(echoOf(await send({ url: target, auth })).headers['x-key']).toBe('abc');
    expect(echoOf(await send({ url: source, auth })).headers['x-key']).toBeUndefined();
    const headers = [newRow('x-key', 'mine')];
    expect(echoOf(await send({ url: target, auth, headers })).headers['x-key']).toBe('mine');
  });
});

describe('cookies', () => {
  const cookie: Cookie = {
    ...{ domain: '127.0.0.1', path: '/', name: 'edited', value: 'by hand', expiresAt: null },
    ...{ httpOnly: false, secure: false, sameSite: '', hostOnly: true },
  };

  it('are kept, sent back, expired and isolated per workspace', async () => {
    const { services, send, workspaceId, me, folder, db, onDisk } = setUp();
    const url = await startHttp((request, response) => {
      const set = {
        '/login': ['id=s3cret; Path=/; HttpOnly', 'scoped=1; Path=/admin'],
        '/logout': ['id=; Max-Age=0; Path=/'],
      }[request.url ?? ''];
      if (set) response.setHeader('Set-Cookie', set);
      if (request.url === '/login') response.writeHead(302, { Location: '/home' });
      response.end(request.headers.cookie ?? 'none');
    });
    expect((await send({ url: `${url}/login` })).text).toBe('id=s3cret');
    expect((await send({ url: `${url}/admin` })).text).toBe('scoped=1; id=s3cret');
    expect((await send({ url, headers: [newRow('Cookie', 'own=1')] })).text).toBe('own=1');
    expect(onDisk().includes('s3cret')).toBe(false);

    const { cookies } = services;
    const other = services.workspaces.create('Other', me);
    expect(await cookies.list(other.id)).toEqual([]);
    expect(await cookies.list(workspaceId)).toMatchObject([
      { name: 'id', value: 's3cret', httpOnly: true, hostOnly: true, expiresAt: null },
      { name: 'scoped', path: '/admin' },
    ]);

    // Another start of the app reads them from the database.
    db.pragma('wal_checkpoint(TRUNCATE)');
    const again = createServices(openAgain(folder), fakeEncryptor);
    expect(await again.cookies.headerFor(workspaceId, url)).toEqual([
      { name: 'id', value: 's3cret' },
    ]);
    expect((await send({ url: `${url}/logout` })).text).toBe('id=s3cret');
    expect((await send({ url })).text).toBe('none');
  });

  it('can be added, changed, deleted and cleared', async () => {
    const { services, workspaceId } = setUp();
    const { cookies } = services;
    const header = () => cookies.headerFor(workspaceId, 'http://127.0.0.1/');
    await cookies.put(workspaceId, cookie, null);
    expect(await header()).toEqual([{ name: 'edited', value: 'by hand' }]);
    await cookies.put(workspaceId, { ...cookie, name: 'renamed' }, cookie);
    expect(await cookies.list(workspaceId)).toEqual([{ ...cookie, name: 'renamed' }]);
    await cookies.put(workspaceId, { ...cookie, name: 'old', expiresAt: Date.now() - 1000 }, null);
    expect(await header()).toHaveLength(1);
    await cookies.delete(workspaceId, { ...cookie, name: 'renamed' });
    expect(await header()).toEqual([]);
    await cookies.put(workspaceId, cookie, null);
    await cookies.clear(workspaceId);
    expect(await cookies.list(workspaceId)).toEqual([]);
  });
});

const openAgain = (folder: string) => temporaryDatabase(folder);

describe('OAuth 2.0', () => {
  /** A small authorization server that checks what the standard requires. */
  async function startServer(options: { expiresIn?: number } = {}) {
    const requests: Record<string, string>[] = [];
    let challenge = '';
    let issued = 0;
    const url = await startHttp((request, response) => {
      const target = new URL(request.url ?? '/', 'http://h');
      if (target.pathname === '/authorize') {
        challenge = target.searchParams.get('code_challenge') ?? '';
        const back = new URL(target.searchParams.get('redirect_uri') ?? '');
        back.searchParams.set('state', target.searchParams.get('state') ?? '');
        back.searchParams.set('code', 'c0de');
        response.writeHead(302, { Location: back.href }).end();
        return;
      }
      void readAll(request).then((body) => {
        const form = Object.fromEntries(new URLSearchParams(String(body)));
        requests.push({ ...form, authorization: request.headers.authorization ?? '' });
        const verifier = createHash('sha256')
          .update(form['code_verifier'] ?? '')
          .digest('base64url');
        const isBadCode =
          form['grant_type'] === 'authorization_code' &&
          (form['code'] !== 'c0de' || verifier !== challenge);
        if (isBadCode || form['client_secret'] === 'wrong') {
          response
            .writeHead(400)
            .end(
              JSON.stringify({ error: 'invalid_client', error_description: 'Not wrong enough' }),
            );
          return;
        }
        response.end(
          JSON.stringify({
            access_token: `token-${++issued}`,
            token_type: 'Bearer',
            expires_in: options.expiresIn ?? 3600,
            ...(form['grant_type'] !== 'client_credentials' && { refresh_token: `r-${issued}` }),
          }),
        );
      });
    });
    return { url, requests };
  }
  const freePort = async () => new URL(await startAndStop()).port;
  const startAndStop = () =>
    new Promise<string>((resolve) => {
      const server = http.createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(`http://127.0.0.1:${port}`));
      });
    });

  it('gets a token with client credentials when sending, and reuses it', async () => {
    const { secret, send, onDisk, oauth, project } = setUp();
    const { url, requests } = await startServer();
    const echo = await startEcho();
    const auth: OAuth2 = {
      ...emptyAuth.oauth2,
      ...{ tokenUrl: `${url}/token`, clientId: 'me:1', scope: 'read' },
      clientSecret: await secret(SECRET),
    };
    const [first, second] = await Promise.all([
      send({ url: echo, auth }),
      send({ url: echo, auth }),
    ]);
    expect(echoOf(first).headers.authorization).toBe('Bearer token-1');
    expect(echoOf(second).headers.authorization).toBe('Bearer token-1');
    const basic = `me%3A1:${new URLSearchParams({ x: SECRET }).toString().slice(2)}`;
    expect(requests).toEqual([
      {
        grant_type: 'client_credentials',
        scope: 'read',
        authorization: `Basic ${Buffer.from(basic).toString('base64')}`,
      },
    ]);
    expect(JSON.stringify(first.exchanges)).not.toContain('token-1');
    expect(onDisk().includes('token-1')).toBe(false);

    expect((await oauth.status(auth, project.id)).state).toBe('valid');
    await oauth.forget(auth, project.id);
    expect((await oauth.status(auth, project.id)).state).toBe('none');
  });

  it('signs in through the browser with PKCE, then renews with the refresh token', async () => {
    const { send, oauth, project, opened, browser } = setUp();
    const { url, requests } = await startServer({ expiresIn: 1 });
    const echo = await startEcho();
    const redirectUri = `http://127.0.0.1:${await freePort()}/callback`;
    const auth: OAuth2 = {
      ...emptyAuth.oauth2,
      ...{ grant: 'authorization_code', authUrl: `${url}/authorize?tenant=1`, redirectUri },
      ...{ tokenUrl: `${url}/token`, clientId: 'app', clientAuth: 'body' },
    };
    expect((await send({ url: echo, auth })).failure?.title).toMatch(/needs an access token/);

    browser.open = async (address) => {
      // Another page that guesses the address must not end the sign-in.
      expect((await fetch(`${redirectUri}?code=evil&state=guess`)).status).toBe(404);
      const page = await fetch(address);
      expect(await page.text()).toContain('You can close this page');
    };
    const status = await oauth.getToken(crypto.randomUUID(), auth, project.id, true);
    expect(status.state).toBe('expired');
    expect(new URL(opened[0] ?? '').searchParams.get('tenant')).toBe('1');
    expect(new URL(opened[0] ?? '').searchParams.get('code_challenge_method')).toBe('S256');

    expect(echoOf(await send({ url: echo, auth })).headers.authorization).toBe('Bearer token-2');
    expect(requests).toMatchObject([
      { grant_type: 'authorization_code', client_id: 'app', redirect_uri: redirectUri },
      { grant_type: 'refresh_token', refresh_token: 'r-1' },
    ]);
  });

  it('can be cancelled, and explains what went wrong', async () => {
    const { secret, oauth, project, browser } = setUp();
    const { url } = await startServer();
    const flowId = crypto.randomUUID();
    const redirectUri = `http://127.0.0.1:${await freePort()}/callback`;
    const auth: OAuth2 = {
      ...emptyAuth.oauth2,
      ...{ tokenUrl: `${url}/token`, authUrl: `${url}/authorize`, clientId: 'a', redirectUri },
    };
    const signIn: OAuth2 = { ...auth, grant: 'authorization_code' };
    const get = (settings: OAuth2) => oauth.getToken(flowId, settings, project.id, true);

    setTimeout(() => oauth.cancel(flowId), 50);
    await expect(get(signIn)).rejects.toThrow('Cancelled.');

    browser.open = async (address) => {
      const state = new URL(address).searchParams.get('state') ?? '';
      await fetch(`${redirectUri}?error=access_denied&state=${state}`);
    };
    await expect(get(signIn)).rejects.toThrow(/refused the sign-in. access_denied/);
    await expect(get({ ...signIn, redirectUri: 'https://example.com/cb' })).rejects.toThrow(
      /redirect URL such as/,
    );
    await expect(get({ ...auth, tokenUrl: '' })).rejects.toThrow(/Enter a token URL/);

    const clientSecret = await secret('wrong');
    const refused = get({ ...auth, clientSecret, clientAuth: 'body' });
    await expect(refused).rejects.toThrow(/status 400.*invalid_client: Not •+ enough/);
  });
});

it('adds auth to requests that were saved before requests had it', () => {
  const folder = temporaryFolder();
  const old = openDatabase(folder, migrations.slice(0, 1));
  const draft: Partial<RequestContent> = emptyRequest();
  delete draft.auth;
  const now = `'d', 0, 0, 'x', 1`;
  old.exec(`
    INSERT INTO workspaces (id, created_at, updated_at, updated_by, revision, name, position)
      VALUES ('8f7f3a52-8df6-4c7a-9f0e-3b0f6a6f2a11', 0, 0, '8f7f3a52-8df6-4c7a-9f0e-3b0f6a6f2a11', 1, 'W', 1);
    INSERT INTO tabs (id, created_at, updated_at, updated_by, revision, workspace_id, kind,
      position, is_active, draft)
      VALUES (${now.replace("'d'", "'0b1c7f8e-52a4-4d0c-8a3c-6f1d2e3a4b5c'")},
        '8f7f3a52-8df6-4c7a-9f0e-3b0f6a6f2a11', 'request', 1, 1, '${JSON.stringify(draft)}');`);
  old.close();
  const { tabs } = createServices(temporaryDatabase(folder), fakeEncryptor);
  const saved = tabs.get('8f7f3a52-8df6-4c7a-9f0e-3b0f6a6f2a11');
  expect(saved.tabs[0]).toMatchObject({ projectId: null, draft: { auth: { type: 'inherit' } } });
});
