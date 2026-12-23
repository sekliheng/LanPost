import diagnosticsChannel from 'node:diagnostics_channel';
import type { Socket } from 'node:net';
import { Readable, type Transform } from 'node:stream';
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createInflateRaw,
  createZstdDecompress,
} from 'node:zlib';
import { Client } from 'undici';
import { headerValue } from '../../shared/headers.ts';
import type { Exchange, Failure, Timing } from '../../shared/http.ts';
import type { HeaderList } from '../../shared/records.ts';
import { methodSchema, type RequestData } from '../../shared/requests.ts';
import { resolveUrl } from '../../shared/url.ts';
import { prepareBody, type FindFile, type PreparedBody } from './body.ts';
import type { BodyWriter, StoredBody } from './bodyStore.ts';
import {
  openConnection,
  proxyAuthorization,
  type ConnectTimes,
  type Proxy,
  type TlsFiles,
} from './connect.ts';
import { CancelledError, describeFailure, InputError, TimeoutError } from './errors.ts';

const MAX_REDIRECTS = 10;

/** How to reach servers. Comes from the global settings. */
export interface Network {
  userAgent: string;
  proxyFor(url: URL): Promise<Proxy | undefined>;
  trustedCertificates(): Promise<readonly string[]>;
  clientCertificateFor(url: URL): Promise<TlsFiles | undefined>;
}

/** Cookies are read and stored for every step of a redirect. */
export interface Cookies {
  headerFor(url: string): Promise<{ name: string; value: string }[]>;
  store(url: string, setCookie: string[]): Promise<void>;
}

export interface EngineInput {
  request: RequestData;
  /** Headers from the auth settings. Not passed on to another server. */
  credentials?: HeaderList;
  cookies?: Cookies;
  network: Network;
  findFile: FindFile;
  newWriter: () => BodyWriter;
  signal: AbortSignal;
}

export interface EngineResult {
  exchanges: Exchange[];
  timing: Timing;
  outcome:
    | {
        ok: true;
        url: string;
        status: number;
        statusText: string;
        headers: HeaderList;
        transferSize: number;
        body: StoredBody;
      }
    | { ok: false; failure: Failure };
}

/** undici reports the exact header text it writes, which the console shows. */
const headerListeners = new WeakMap<object, (text: string) => void>();
diagnosticsChannel.subscribe('undici:client:sendHeaders', (message) => {
  const { socket, headers } = message as { socket: object; headers: string };
  headerListeners.get(socket)?.(headers);
});

/** Stops a request that has been silent for too long, or that the user cancelled. */
class Watchdog {
  readonly signal: AbortSignal;
  readonly #controller = new AbortController();
  readonly #timeoutMs: number;
  readonly #user: AbortSignal;
  #timer: NodeJS.Timeout | undefined;

  constructor(timeoutMs: number, user: AbortSignal) {
    this.#timeoutMs = timeoutMs;
    this.#user = user;
    this.signal = this.#controller.signal;
    user.addEventListener('abort', this.#cancel, { once: true });
    if (user.aborted) this.#cancel();
    this.progress();
  }

  /** Call whenever data moves. */
  progress(): void {
    clearTimeout(this.#timer);
    if (this.#timeoutMs === 0 || this.signal.aborted) return;
    this.#timer = setTimeout(
      () => this.#controller.abort(new TimeoutError('Timed out')),
      this.#timeoutMs,
    );
  }

  stop(): void {
    clearTimeout(this.#timer);
    this.#user.removeEventListener('abort', this.#cancel);
  }

  readonly #cancel = () => this.#controller.abort(new CancelledError('Cancelled'));
}

export async function sendRequest(input: EngineInput): Promise<EngineResult> {
  const { request } = input;
  const { timeoutMs, followRedirects } = request.settings;
  const started = performance.now();
  const exchanges: Exchange[] = [];
  const watchdog = new Watchdog(timeoutMs, input.signal);
  let address = request.url;
  let proxy: Proxy | undefined;

  try {
    let url = resolveUrl(request.url, request.pathVariables);
    address = url.href;
    let method = checkedMethod(request.method);
    let body = await prepareBody(request.body, input.findFile);
    let headers = requestHeaders(input, url, body);

    for (let redirects = 0; ; redirects++) {
      proxy = await input.network.proxyFor(url);
      const hop = await exchange({
        ...{ input, watchdog, exchanges, url, method, body, proxy },
        headers: await withCookies(headers, url, input.cookies),
      });
      const setCookie = hop.headers.filter(([name]) => name.toLowerCase() === 'set-cookie');
      await input.cookies?.store(
        url.href,
        setCookie.map(([, value]) => value),
      );
      const location = headerValue(hop.headers, 'location');
      const isRedirect = [301, 302, 303, 307, 308].includes(hop.status) && location !== undefined;
      if (!isRedirect || !followRedirects) {
        // The transfer size and timing are only known once the body is complete.
        const stored = await hop.readBody();
        const { status, statusText, headers: received, transferSize } = hop;
        const response = { status, statusText, headers: received, transferSize, body: stored };
        return {
          exchanges,
          timing: { ...lastTiming(exchanges), total: performance.now() - started },
          outcome: { ok: true, url: url.href, ...response },
        };
      }
      await hop.dispose();
      if (redirects >= MAX_REDIRECTS) {
        throw new InputError(
          'network',
          `The server redirected more than ${MAX_REDIRECTS} times.`,
          `The last redirect was to ${location}`,
          [
            'The console lists every step.',
            'Turn off “Follow redirects” in the Settings tab to see the first response.',
          ],
        );
      }

      const next = nextUrl(location, url);
      if (next.origin !== url.origin) {
        headers = withoutCredentials(headers, input.credentials);
      }
      const becomesGet =
        (hop.status === 303 && method !== 'HEAD' && method !== 'GET') ||
        ((hop.status === 301 || hop.status === 302) && method === 'POST');
      if (becomesGet) {
        method = 'GET';
        body = undefined;
        headers = headers.filter(([name]) => !/^content-/i.test(name));
      }
      url = next;
      address = url.href;
    }
  } catch (error) {
    // Aborting surfaces as different errors depending on the step, so ask the signal first.
    const cause: unknown = watchdog.signal.aborted ? watchdog.signal.reason : error;
    const failure = describeFailure(cause, {
      url: address,
      timeoutMs,
      proxy: proxy && `${proxy.host}:${proxy.port}`,
    });
    return {
      exchanges,
      timing: { ...lastTiming(exchanges), total: performance.now() - started },
      outcome: { ok: false, failure },
    };
  } finally {
    watchdog.stop();
  }
}

interface Hop {
  status: number;
  statusText: string;
  headers: HeaderList;
  transferSize: number;
  readBody(): Promise<StoredBody>;
  dispose(): Promise<void>;
}

/** Sends one request on its own connection, so that every timing step is real. */
async function exchange(options: {
  input: EngineInput;
  watchdog: Watchdog;
  exchanges: Exchange[];
  url: URL;
  method: string;
  headers: HeaderList;
  body: PreparedBody | undefined;
  proxy: Proxy | undefined;
}): Promise<Hop> {
  const { input, watchdog, exchanges, url, method, body, proxy } = options;
  const { signal } = watchdog;
  const times: ConnectTimes = { start: performance.now() };
  let sent: number | undefined;
  let answered: number | undefined;
  // Plain HTTP goes to the proxy with the full address. HTTPS uses a tunnel instead.
  const viaPlainProxy = proxy !== undefined && url.protocol === 'http:';
  const authorization = viaPlainProxy ? proxyAuthorization(proxy) : undefined;
  const headers: HeaderList = authorization
    ? [...options.headers, ['Proxy-Authorization', authorization]]
    : options.headers;

  const record: Exchange = {
    method,
    url: url.href,
    via: proxy ? `${proxy.host}:${proxy.port}` : null,
    requestHeaders: headers,
    requestBody: body?.preview ?? '',
    status: null,
    statusText: '',
    responseHeaders: [],
    timing: { dns: null, connect: null, tls: null, wait: null, download: null, total: 0 },
  };
  exchanges.push(record);
  const updateTiming = (ended?: number) => {
    record.timing = timingOf(times, sent, answered, ended);
  };

  const ca = url.protocol === 'https:' ? await input.network.trustedCertificates() : [];
  const client =
    url.protocol === 'https:' ? await input.network.clientCertificateFor(url) : undefined;
  times.start = performance.now();
  let connection: Socket | undefined;
  const http = new Client(viaPlainProxy ? proxyOrigin(proxy) : url.origin, {
    // The watchdog handles time limits.
    headersTimeout: 0,
    bodyTimeout: 0,
    allowH2: false,
    connect: (_options, callback) => {
      openConnection({
        target: url,
        proxy,
        verifyTls: input.request.settings.verifyTls,
        ca,
        client,
        signal,
        times,
      }).then(
        (socket) => {
          connection = socket;
          watchdog.progress();
          headerListeners.set(socket, (text) => {
            sent = performance.now();
            record.requestHeaders = readHeaderText(text);
          });
          callback(null, socket as Parameters<typeof callback>[1] & Socket);
        },
        (error: Error) => callback(error, null),
      );
    },
  });
  const close = async () => {
    connection?.destroy();
    await http.destroy().catch(() => undefined);
  };

  try {
    const response = await http.request({
      method: method as 'GET',
      path: viaPlainProxy ? url.origin + url.pathname + url.search : url.pathname + url.search,
      headers: headers.flat(),
      body: body && body.length > 0 ? Readable.from(uploading(body, watchdog)) : null,
      responseHeaders: 'raw',
      signal,
    });
    answered = performance.now();
    watchdog.progress();
    record.status = response.statusCode;
    record.statusText = response.statusText;
    record.responseHeaders = pairs(response.headers as unknown as (string | Buffer)[]);
    updateTiming();

    const hop = {
      status: response.statusCode,
      statusText: response.statusText,
      headers: record.responseHeaders,
      transferSize: 0,
      async readBody() {
        const writer = input.newWriter();
        try {
          const received = async function* () {
            for await (const chunk of response.body as AsyncIterable<Buffer>) {
              hop.transferSize += chunk.length;
              watchdog.progress();
              yield chunk;
            }
          };
          const encoding = headerValue(hop.headers, 'content-encoding');
          for await (const chunk of decompressed(received(), encoding)) await writer.write(chunk);
          return await writer.finish();
        } catch (error) {
          await writer.discard();
          throw error;
        } finally {
          updateTiming(performance.now());
          await close();
        }
      },
      dispose: async () => {
        updateTiming(performance.now());
        // Nobody reads this body, so closing the connection under it is not an error.
        response.body.on('error', () => undefined);
        await close();
      },
    };
    return hop;
  } catch (error) {
    updateTiming(performance.now());
    await close();
    throw error;
  }
}

async function* uploading(body: PreparedBody, watchdog: Watchdog): AsyncGenerator<Buffer> {
  for await (const chunk of body.chunks()) {
    watchdog.progress();
    yield chunk;
  }
}

function checkedMethod(method: string): string {
  const parsed = methodSchema.safeParse(method.trim());
  if (parsed.success) return parsed.data;
  throw new InputError(
    'input',
    method.trim() === ''
      ? 'Choose a method for this request.'
      : `“${method}” is not a valid method.`,
    parsed.error.issues[0]?.message ?? '',
    [],
  );
}

/** Adds what the user left out. A header the user set always wins. */
/**
 * The headers of the user, with auth and the app's name. What the user typed wins. Moves a user
 * name in the URL to a header.
 */
export function baseHeaders(
  request: Pick<RequestData, 'headers'>,
  credentials: HeaderList,
  userAgent: string,
  url: URL,
): HeaderList {
  const headers: HeaderList = request.headers
    .filter((row) => row.enabled && row.key.trim() !== '')
    .map((row) => [row.key.trim(), row.value.trim()]);
  const add = (name: string, value: string) => {
    if (headerValue(headers, name) === undefined) headers.push([name, value]);
  };
  for (const [name, value] of credentials) add(name, value);
  for (const [name, value] of headers) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      throw new InputError('input', `“${name}” is not a valid header name.`, '', [
        'Header names can only use letters, numbers and a few symbols such as “-”.',
      ]);
    }
    if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) {
      throw new InputError(
        'input',
        `The value of the header “${name}” has a character that headers cannot hold.`,
        'Headers cannot contain line breaks, emoji or most non-Latin letters.',
        ['Encode the value first, for example with percent-encoding.'],
      );
    }
  }
  if (url.username !== '' || url.password !== '') {
    const account = [url.username, url.password].map(decodeURIComponent).join(':');
    add('Authorization', `Basic ${Buffer.from(account).toString('base64')}`);
    url.username = '';
    url.password = '';
  }
  add('User-Agent', userAgent);
  return headers;
}

function requestHeaders(
  { request, credentials = [], network }: EngineInput,
  url: URL,
  body: PreparedBody | undefined,
): HeaderList {
  const headers = baseHeaders(request, credentials, network.userAgent, url);
  const add = (name: string, value: string) => {
    if (headerValue(headers, name) === undefined) headers.push([name, value]);
  };
  add('Accept', '*/*');
  add('Accept-Encoding', 'gzip, deflate, br, zstd');
  if (body?.contentType) add('Content-Type', body.contentType);
  if (body && body.length > 0) add('Content-Length', String(body.length));
  return headers;
}

function nextUrl(location: string, current: URL): URL {
  const next = URL.canParse(location, current.href) ? new URL(location, current.href) : undefined;
  if (next && (next.protocol === 'http:' || next.protocol === 'https:')) return next;
  throw new InputError(
    'network',
    'The server redirected to an address that cannot be opened.',
    `The redirect was to ${location}`,
    ['Turn off “Follow redirects” in the Settings tab to see this response.'],
  );
}

const withoutCredentials = (headers: HeaderList, credentials: HeaderList = []): HeaderList =>
  headers.filter(
    ([name]) =>
      !/^(authorization|cookie|host)$/i.test(name) && headerValue(credentials, name) === undefined,
  );

/** A Cookie header the user set replaces the saved cookies. */
export async function withCookies(
  headers: HeaderList,
  url: URL,
  cookies: Cookies | undefined,
): Promise<HeaderList> {
  if (!cookies || headerValue(headers, 'cookie') !== undefined) return headers;
  const saved = await cookies.headerFor(url.href);
  if (saved.length === 0) return headers;
  const text = saved.map(({ name, value }) => (name === '' ? value : `${name}=${value}`));
  return [...headers, ['Cookie', text.join('; ')]];
}

export const proxyOrigin = ({ host, port }: Proxy) =>
  `http://${host.includes(':') ? `[${host}]` : host}:${port}`;

function readHeaderText(text: string): HeaderList {
  return text
    .split('\r\n')
    .slice(1)
    .filter((line) => line !== '')
    .map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon), line.slice(colon + 1).trim()];
    });
}

function pairs(raw: readonly (string | Buffer)[]): HeaderList {
  const list: HeaderList = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const text = (part: string | Buffer | undefined) =>
      Buffer.isBuffer(part) ? part.toString('latin1') : (part ?? '');
    list.push([text(raw[i]), text(raw[i + 1])]);
  }
  return list;
}

/** Undoes Content-Encoding. A body in an unknown encoding is passed on as it is. */
async function* decompressed(
  source: AsyncIterable<Buffer>,
  encoding: string | undefined,
): AsyncIterable<Buffer> {
  const names = (encoding ?? '')
    .toLowerCase()
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '' && name !== 'identity')
    .reverse();
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) return;
  const whole = async function* () {
    yield first.value;
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      yield next.value;
    }
  };

  let stream: AsyncIterable<Buffer> = whole();
  for (const [index, name] of names.entries()) {
    const step = decompressor(name, index === 0 ? first.value : undefined);
    if (!step) break;
    stream = pipe(stream, step);
  }
  yield* stream;
}

function pipe(source: AsyncIterable<Buffer>, step: Transform): AsyncIterable<Buffer> {
  const readable = Readable.from(source);
  readable.on('error', (error) => step.destroy(error));
  step.on('close', () => readable.destroy());
  return readable.pipe(step) as AsyncIterable<Buffer>;
}

function decompressor(name: string, start: Buffer | undefined): Transform | undefined {
  if (name === 'gzip' || name === 'x-gzip') return createGunzip();
  if (name === 'br') return createBrotliDecompress();
  if (name === 'zstd') return createZstdDecompress();
  // Some servers send "deflate" without the zlib header that the standard asks for.
  if (name === 'deflate') {
    return start && ((start[0] ?? 0) & 0x0f) !== 8 ? createInflateRaw() : createInflate();
  }
  return undefined;
}

function timingOf(
  { start, dns, connected, secured }: ConnectTimes,
  sent: number | undefined,
  answered: number | undefined,
  ended: number | undefined,
): Timing {
  const between = (from: number | undefined, to: number | undefined) =>
    from === undefined || to === undefined ? null : Math.max(0, to - from);
  return {
    dns: between(start, dns),
    connect: between(dns ?? start, connected),
    tls: between(connected, secured),
    wait: between(sent ?? secured ?? connected, answered),
    download: between(answered, ended),
    total: (ended ?? performance.now()) - start,
  };
}

const lastTiming = (exchanges: readonly Exchange[]): Timing =>
  exchanges.at(-1)?.timing ?? {
    dns: null,
    connect: null,
    tls: null,
    wait: null,
    download: null,
    total: 0,
  };
