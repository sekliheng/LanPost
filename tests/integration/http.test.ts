import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { join } from 'node:path';
import {
  brotliCompressSync,
  deflateRawSync,
  deflateSync,
  gzipSync,
  zstdCompressSync,
} from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import { sendRequest } from '../../src/main/http/engine.ts';
import { createNetwork } from '../../src/main/http/network.ts';
import { OAuthService } from '../../src/main/http/oauth.ts';
import { HttpService } from '../../src/main/http/service.ts';
import { createServices } from '../../src/main/services/index.ts';
import { headerValue } from '../../src/shared/headers.ts';
import {
  defaultRequestSettings,
  emptyRequest,
  newFormRow,
  newRow,
  type RequestContent,
  type RequestSettings,
} from '../../src/shared/requests.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';
import { newSession } from './scriptSession.ts';
import {
  listen,
  makeCertificate,
  readAll,
  startHttp,
  startHttps,
  startProxy,
} from './httpServers.ts';

function setUp() {
  const folder = temporaryFolder();
  const services = createServices(temporaryDatabase(), fakeEncryptor);
  const bodies = new BodyStore(join(folder, 'bodies'));
  const network = createNetwork(
    services.settings,
    services.localValues,
    () => Promise.resolve('DIRECT'),
    'Test/1',
  );
  const addFile = (name: string, content: string | Buffer) => {
    const file = { fileId: crypto.randomUUID(), fileName: name };
    // Windows does not allow quotes in file names. The name that is sent is the one above.
    const path = join(folder, name.replaceAll('"', ''));
    writeFileSync(path, content);
    services.localValues.setFilePath(file.fileId, path);
    return file;
  };
  const send = (
    changes: Partial<Omit<RequestContent, 'settings'>> & { settings?: Partial<RequestSettings> },
    signal = new AbortController().signal,
  ) =>
    sendRequest({
      request: {
        ...emptyRequest(),
        ...changes,
        settings: { ...defaultRequestSettings, timeoutMs: 5000, ...changes.settings },
      },
      network,
      findFile: (id) => services.localValues.getFilePath(id),
      newWriter: () => bodies.newWriter(),
      signal,
    });
  const get = async (...args: Parameters<typeof send>) => {
    const result = await send(...args);
    if (!result.outcome.ok) throw new Error(JSON.stringify(result.outcome.failure));
    return { ...result, ...result.outcome, text: result.outcome.body.shown.toString() };
  };
  const fail = async (...args: Parameters<typeof send>) => {
    const { outcome } = await send(...args);
    if (outcome.ok) throw new Error(`Expected a failure, got ${outcome.status}`);
    return outcome.failure;
  };
  return { folder, services, bodies, network, addFile, send, get, fail };
}

/** Answers with what it received. */
const echo = () =>
  startHttp((request, response) => {
    void readAll(request).then((body) => {
      response.setHeader('Content-Type', 'application/json');
      response.setHeader('X-Method', request.method ?? '');
      const { method, url, rawHeaders } = request;
      response.end(JSON.stringify({ method, url, rawHeaders, body: body.toString('latin1') }));
    });
  });

describe('requests', () => {
  it('send the method, address and headers, and report exactly what was sent', async () => {
    const { get } = setUp();
    const result = await get({
      method: 'PURGE',
      url: `${await echo()}/users/:id?q=a b&x=%2F#part`,
      pathVariables: [{ key: 'id', value: 'a/b', description: '' }],
      headers: [
        newRow('X-One', '1'),
        newRow('x-one', '2'),
        { ...newRow('X-Off', 'no'), enabled: false },
        newRow('User-Agent', 'Mine'),
      ],
    });
    const received = JSON.parse(result.text) as Record<string, unknown> & { rawHeaders: string[] };
    expect(received).toMatchObject({ method: 'PURGE', url: '/users/a%2Fb?q=a%20b&x=%2F' });
    expect(received.rawHeaders.join('|')).toContain('X-One|1|x-one|2|User-Agent|Mine');
    expect(received.rawHeaders).not.toContain('X-Off');
    expect(result.exchanges[0]?.requestHeaders.flat()).toEqual(received.rawHeaders);
    expect(result.timing.total).toBeGreaterThan(0);
    expect(result.timing.connect).not.toBeNull();
    expect(result.timing.tls).toBeNull();
  });

  it('send form data with files', async () => {
    const { get, addFile } = setUp();
    const file = addFile('photo "1".png', Buffer.from([1, 2, 255]));
    const result = await get({
      method: 'POST',
      url: await echo(),
      body: {
        type: 'form-data',
        rows: [
          newFormRow('name', 'Ana'),
          { ...newFormRow('off', 'x'), enabled: false },
          { ...newFormRow('photo'), kind: 'file', file },
        ],
      },
    });
    const { body, rawHeaders } = JSON.parse(result.text) as { body: string; rawHeaders: string[] };
    const boundary = /boundary=(\S+)/.exec(rawHeaders.join(' '))?.[1];
    expect(body).toBe(
      [
        `--${boundary}`,
        'Content-Disposition: form-data; name="name"',
        '',
        'Ana',
        `--${boundary}`,
        'Content-Disposition: form-data; name="photo"; filename="photo %221%22.png"',
        'Content-Type: image/png',
        '',
        '\x01\x02\xff',
        `--${boundary}--`,
        '',
      ].join('\r\n'),
    );
    expect(result.exchanges[0]?.requestBody).toContain('(contents of photo "1".png, 3 bytes)');
  });

  it('send url-encoded, raw, GraphQL and binary bodies', async () => {
    const { get, addFile } = setUp();
    const url = await echo();
    const post = async (body: RequestContent['body']) => {
      const received = JSON.parse((await get({ method: 'POST', url, body })).text) as {
        body: string;
        rawHeaders: string[];
      };
      const at = received.rawHeaders.indexOf('Content-Type');
      return [received.rawHeaders[at + 1], received.body];
    };
    expect(await post({ type: 'urlencoded', rows: [newRow('a b', '1&2')] })).toEqual([
      'application/x-www-form-urlencoded',
      'a+b=1%262',
    ]);
    expect(await post({ type: 'raw', language: 'xml', text: '<a/>' })).toEqual([
      'application/xml',
      '<a/>',
    ]);
    expect(await post({ type: 'graphql', query: '{ me }', variables: '{"a":1}' })).toEqual([
      'application/json',
      '{"query":"{ me }","variables":{"a":1}}',
    ]);
    expect(await post({ type: 'binary', file: addFile('data.bin', 'raw bytes') })).toEqual([
      'application/octet-stream',
      'raw bytes',
    ]);
  });

  it('upload a large file without a fault', async () => {
    const { get, addFile } = setUp();
    const content = randomBytes(30_000_000);
    let received = 0;
    const url = await startHttp((request, response) => {
      request.on('data', (chunk: Buffer) => (received += chunk.length));
      request.on('end', () => response.end('ok'));
    });
    await get({ method: 'PUT', url, body: { type: 'binary', file: addFile('big', content) } });
    expect(received).toBe(content.length);
  });
});

describe('responses', () => {
  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['deflate', deflateRawSync],
    ['br', brotliCompressSync],
    ['zstd', zstdCompressSync],
  ])('are decompressed from %s', async (encoding, compress) => {
    const { get } = setUp();
    const compressed = compress(Buffer.from('hello '.repeat(1000)));
    const url = await startHttp((_request, response) => {
      response.setHeader('Content-Encoding', encoding);
      response.end(compressed);
    });
    const result = await get({ url });
    expect(result.text).toBe('hello '.repeat(1000));
    expect(result.transferSize).toBe(compressed.length);
  });

  it('keep header case, order and repeats', async () => {
    const { get } = setUp();
    const url = await startHttp((_request, response) => {
      response.writeHead(207, 'Mixed', ['Set-Cookie', 'a=1', 'X-Case', 'Yes', 'Set-Cookie', 'b=2']);
      response.end();
    });
    const { headers, status, statusText } = await get({ url });
    expect([status, statusText]).toEqual([207, 'Mixed']);
    expect(headers.slice(0, 3)).toEqual([
      ['Set-Cookie', 'a=1'],
      ['X-Case', 'Yes'],
      ['Set-Cookie', 'b=2'],
    ]);
  });

  it('may have no body', async () => {
    const { get } = setUp();
    const url = await startHttp((_request, response) => {
      response.setHeader('Content-Encoding', 'gzip');
      response.end();
    });
    expect((await get({ url, method: 'HEAD' })).body.size).toBe(0);
    expect((await get({ url })).body.size).toBe(0);
  });

  it('of 100 MB go to a file, and only the start is kept in memory', async () => {
    const { get, bodies, folder } = setUp();
    const block = randomBytes(1_000_000);
    const url = await startHttp((_request, response) => {
      void (async () => {
        for (let i = 0; i < 100; i++) {
          if (!response.write(block))
            await new Promise((resolve) => response.once('drain', resolve));
        }
        response.end();
      })();
    });
    const { body, status, statusText, headers } = await get({ url });
    expect(body.size).toBe(100_000_000);
    expect(body.shown.equals(block.subarray(0, 500_000))).toBe(true);

    const stored = { id: 'r', url, status, statusText, headers, body };
    bodies.put('tab', stored);
    const target = join(folder, 'saved');
    await bodies.saveTo(stored, target);
    expect((await stat(target)).size).toBe(100_000_000);
    expect((await readFile(target)).subarray(-1_000_000).equals(block)).toBe(true);

    bodies.release('tab');
    await expect.poll(() => existsSync(body.path ?? '')).toBe(false);
  });
});

describe('redirects', () => {
  const start = () =>
    startHttp((request, response) => {
      const [, status, rest] = /^\/(\d{3})\/(.*)$/.exec(request.url ?? '') ?? [];
      if (status) response.writeHead(Number(status), { Location: `/${rest}` }).end('moved');
      else if (request.url === '/loop') response.writeHead(302, { Location: '/loop' }).end();
      else if (request.url === '/bad') response.writeHead(302, { Location: 'file:///etc' }).end();
      else
        void readAll(request).then((body) =>
          response.end(`${request.method} ${body} ${request.headers['content-type'] ?? '-'}`),
        );
    });
  const body = { type: 'raw', language: 'text', text: 'hi' } as const;

  it.each([
    [301, 'GET  -'],
    [302, 'GET  -'],
    [303, 'GET  -'],
    [307, 'POST hi text/plain'],
    [308, 'POST hi text/plain'],
  ])('%i continues as "%s"', async (status, expected) => {
    const { get } = setUp();
    const result = await get({ method: 'POST', url: `${await start()}/${status}/end`, body });
    expect(result.text).toBe(expected);
    expect(result.exchanges.map((e) => e.status)).toEqual([status, 200]);
  });

  it('can be turned off, and stop when they never end', async () => {
    const { get, fail } = setUp();
    const url = await start();
    const first = await get({ url: `${url}/302/end`, settings: { followRedirects: false } });
    expect([first.status, first.text]).toEqual([302, 'moved']);
    expect((await fail({ url: `${url}/loop` })).title).toMatch(/more than 10 times/);
    expect((await fail({ url: `${url}/bad` })).title).toMatch(/cannot be opened/);
  });

  it('do not pass credentials on to another server', async () => {
    const { get } = setUp();
    const other = await echo();
    const url = await startHttp((request, response) => {
      const target = request.url === '/away' ? other : '/away';
      response.writeHead(302, { Location: target }).end();
    });
    const { text, exchanges } = await get({
      url,
      headers: [newRow('Authorization', 'secret'), newRow('Cookie', 'c=1'), newRow('X-Keep', '1')],
    });
    expect(headerValue(exchanges[1]?.requestHeaders ?? [], 'authorization')).toBe('secret');
    expect(text).not.toMatch(/secret|c=1/);
    expect(text).toContain('X-Keep');
  });
});

describe('failures say what went wrong', () => {
  it('for a refused connection, an unknown host and a bad URL', async () => {
    const { fail } = setUp();
    const free = net.createServer();
    await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', resolve));
    const { port } = free.address() as net.AddressInfo;
    await new Promise((resolve) => free.close(resolve));

    const refused = await fail({ url: `127.0.0.1:${port}` });
    expect(refused.kind).toBe('refused');
    expect(refused.hints).toContain('Check that the server is running.');
    expect((await fail({ url: 'http://no-such-host.invalid' })).kind).toBe('dns');
    expect((await fail({ url: '' })).kind).toBe('input');
    expect((await fail({ url: 'ftp://example.com' })).title).toContain('ftp://');
    expect((await fail({ url: 'localhost/:id', pathVariables: [] })).title).toContain('“id”');
  });

  it('when the server is silent, but not when it is slow and steady', async () => {
    const { fail, get } = setUp();
    const url = await startHttp((request, response) => {
      if (request.url === '/silent') return;
      let left = 6;
      const timer = setInterval(() => {
        response.write('.');
        if (--left === 0) {
          clearInterval(timer);
          response.end();
        }
      }, 100);
    });
    const settings = { timeoutMs: 300 };
    const failure = await fail({ url: `${url}/silent`, settings });
    expect(failure.kind).toBe('timeout');
    expect(failure.title).toContain('0.3 seconds');
    expect((await get({ url: `${url}/steady`, settings })).text).toBe('......');
  });

  it('when the connection breaks or the answer is not HTTP', async () => {
    const { fail } = setUp();
    const cut = await startHttp((_request, response) => {
      response.writeHead(200, { 'Content-Length': '100' });
      response.write('part', () => response.destroy());
    });
    expect((await fail({ url: cut })).title).toMatch(/closed the connection/);
    const strange = await listen(net.createServer((socket) => socket.end('SSH-2.0-Server\r\n')));
    expect((await fail({ url: `127.0.0.1:${strange}` })).title).toMatch(/valid HTTP/);
  });

  it('when a header, method, file or compressed body is not valid', async () => {
    const { fail, services } = setUp();
    const url = await startHttp((_request, response) => {
      response.setHeader('Content-Encoding', 'gzip');
      response.end('not gzip');
    });
    expect((await fail({ url, headers: [newRow('Bad Name', '1')] })).title).toContain('Bad Name');
    expect((await fail({ url, headers: [newRow('X', 'a\r\nY: b')] })).kind).toBe('input');
    expect((await fail({ url, headers: [newRow('X', '😀')] })).kind).toBe('input');
    expect((await fail({ url, method: 'NOT OK' })).kind).toBe('input');
    expect((await fail({ url })).title).toMatch(/decompressed/);

    const file = { fileId: crypto.randomUUID(), fileName: 'gone.txt' };
    const body = { type: 'binary', file } as const;
    expect((await fail({ url, body })).title).toMatch(/where “gone.txt” is/);
    services.localValues.setFilePath(file.fileId, '/no/such/gone.txt');
    expect((await fail({ url, body })).title).toMatch(/could not be read/);
  });
});

describe('cancelling', () => {
  it('stops a download and leaves no file behind', async () => {
    const { send, folder } = setUp();
    const controller = new AbortController();
    const url = await startHttp((_request, response) => {
      const block = randomBytes(1_000_000);
      const more = () => {
        while (!response.destroyed && response.write(block));
        if (!response.destroyed) response.once('drain', more);
      };
      more();
    });
    setTimeout(() => controller.abort(), 200);
    const { outcome } = await send({ url }, controller.signal);
    expect(outcome).toMatchObject({ ok: false, failure: { kind: 'cancelled' } });
    expect(readdirSync(join(folder, 'bodies'))).toEqual([]);
  });

  it('stops before connecting', async () => {
    const { send } = setUp();
    const { outcome } = await send({ url: 'http://127.0.0.1:1' }, AbortSignal.abort());
    expect(outcome).toMatchObject({ ok: false, failure: { kind: 'cancelled' } });
  });
});

describe('TLS', () => {
  const hello = (_request: http.IncomingMessage, response: http.ServerResponse) =>
    void response.end('secure');

  it('rejects certificates that cannot be trusted, unless checking is off', async () => {
    const { get, fail } = setUp();
    const ca = await makeCertificate({ name: 'Test CA' });
    const good = await makeCertificate({ name: 'good', issuer: ca });
    const self = await startHttps(await makeCertificate({ name: 'localhost' }), hello);
    const unknown = await startHttps(good, hello);

    expect((await fail({ url: self })).title).toMatch(/self-signed/);
    expect((await fail({ url: unknown })).kind).toBe('tls');
    const result = await get({ url: self, settings: { verifyTls: false } });
    expect(result.text).toBe('secure');
    expect(result.timing.tls).toBeGreaterThan(0);
  });

  it('accepts an added CA, but not expired certificates or wrong names', async () => {
    const { get, fail, services, addFile } = setUp();
    const ca = await makeCertificate({ name: 'Test CA' });
    services.settings.update({ caCertificates: [addFile('ca.pem', ca.cert)] });
    const start = async (options: { host?: string; expired?: boolean }) =>
      startHttps(await makeCertificate({ name: 'server', issuer: ca, ...options }), hello);

    expect((await get({ url: await start({}) })).text).toBe('secure');
    expect((await fail({ url: await start({ expired: true }) })).title).toMatch(/expired/);
    expect((await fail({ url: await start({ host: 'other.test' }) })).title).toMatch(
      /different host/,
    );
  });

  it('sends a client certificate only to its host', async () => {
    const { get, fail, services, addFile } = setUp();
    const ca = await makeCertificate({ name: 'Test CA' });
    const server = await makeCertificate({ name: 'server', issuer: ca });
    const client = await makeCertificate({ name: 'client', issuer: ca });
    const url = await startHttps({ ...server, ca: ca.cert, requestCert: true }, hello);
    services.settings.update({ caCertificates: [addFile('ca.pem', ca.cert)] });
    expect((await fail({ url })).kind).not.toBe('cancelled');

    const certificate = {
      id: crypto.randomUUID(),
      format: 'pem' as const,
      certificate: addFile('client.pem', client.cert),
      key: addFile('client.key', client.key),
      hasPassphrase: false,
    };
    services.settings.update({ clientCertificates: [{ ...certificate, host: 'other.test' }] });
    await fail({ url });
    services.settings.update({ clientCertificates: [{ ...certificate, host: 'localhost' }] });
    expect((await get({ url })).text).toBe('secure');
  });

  it('explains http and https mix-ups', async () => {
    const { fail } = setUp();
    const url = await startHttp(hello);
    const failure = await fail({ url: url.replace('http:', 'https:') });
    expect(failure.kind).toBe('tls');
    expect(failure.hints[0]).toMatch(/http:\/\//);
  });
});

describe('a proxy', () => {
  it('carries plain and secure requests, with its password', async () => {
    const { get, fail, services } = setUp();
    const { port, seen } = await startProxy('me:p@ss');
    const { settings } = services;
    const base = { ...settings.get().proxy, mode: 'manual' as const, host: '127.0.0.1', port };
    const plain = await echo();
    const secure = await startHttps(await makeCertificate({ name: 'localhost' }), (_q, response) =>
      response.end('secure'),
    );
    const relaxed = { verifyTls: false };

    settings.update({ proxy: { ...base, username: 'me', bypass: '' } });
    expect((await get({ url: plain })).status).toBe(407);
    expect((await fail({ url: secure, settings: relaxed })).title).toMatch(/407/);

    await settings.setSecret({ kind: 'proxy' }, 'p@ss');
    const { text, exchanges } = await get({ url: `${plain}/path?q=1` });
    expect(JSON.parse(text)).toMatchObject({ url: '/path?q=1' });
    expect(exchanges[0]?.via).toBe(`127.0.0.1:${port}`);
    expect((await get({ url: secure, settings: relaxed })).text).toBe('secure');
    expect(seen.at(-2)).toBe(`GET ${plain}/path?q=1`);
    expect(seen.at(-1)).toBe(`CONNECT ${new URL(secure).host}`);

    const count = seen.length;
    settings.update({ proxy: { ...settings.get().proxy, bypass: '127.0.0.1' } });
    await get({ url: plain });
    expect(seen).toHaveLength(count);
  });
});

describe('the HTTP service', () => {
  it('writes history, keeps one response per tab and cancels by ID', async () => {
    const { services, network, bodies } = setUp();
    const openBrowser = () => Promise.resolve();
    const oauth = new OAuthService({ services, network, bodies, openBrowser });
    const service = new HttpService({ services, network, bodies, oauth, newSession });
    const workspaceId = services.workspaces.list()[0]?.id ?? '';
    const [tabId, sendId] = [crypto.randomUUID(), crypto.randomUUID()];
    const url = await startHttp((request, response) => {
      if (request.url === '/ok') response.end('ok');
    });
    const send = async (path: string) => {
      const answer = await service.send({
        sendId,
        tabId,
        workspaceId,
        requestId: null,
        projectId: null,
        name: 'Test',
        request: { ...emptyRequest(), url: url + path },
      });
      if (answer.status !== 'sent') throw new Error('Not sent');
      return answer.result;
    };

    const first = await send('/ok');
    const second = await send('/ok');
    if (!first.outcome.ok || !second.outcome.ok) throw new Error('Failed');
    expect(bodies.get(first.outcome.response.id)).toBeUndefined();
    expect(bodies.get(second.outcome.response.id)?.body.shown.toString()).toBe('ok');

    const hanging = send('/hang');
    setTimeout(() => service.cancel(sendId), 100);
    expect((await hanging).outcome).toMatchObject({ failure: { kind: 'cancelled' } });
    expect(services.history.list(workspaceId, '').map((h) => h.status)).toEqual([null, 200, 200]);
    expect(services.history.list(workspaceId, 'hang')).toHaveLength(1);
    expect(services.history.list(workspaceId, '%')).toHaveLength(0);
  });
});
