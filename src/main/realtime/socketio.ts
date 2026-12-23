import type { Agent } from 'node:http';
import { splitUrl, resolveUrl } from '../../shared/url.ts';
import type { HeaderList } from '../../shared/records.ts';
import type { ConnectionOf } from '../../shared/realtime/request.ts';
import { headerValue } from '../../shared/headers.ts';
import { openConnection } from '../http/connect.ts';
import { baseHeaders } from '../http/engine.ts';
import { InputError } from '../http/errors.ts';
import { RefusedError, writeHeaders, type Ending, type Link, type LinkInput } from './adapter.ts';
import { createHandshakeAgent, type HandshakeAgent } from './handshakeAgent.ts';

type Settings = ConnectionOf<'socketio'>;

// The three versions of the client differ, but have these parts in common.
interface Emitter {
  on(event: string, listener: (...args: never[]) => void): unknown;
}
interface IoSocket extends Emitter {
  id?: string;
  connected: boolean;
  open(): void;
  disconnect(): void;
  emit(event: string, ...args: unknown[]): unknown;
  onAny?(listener: (event: string, ...args: unknown[]) => void): unknown;
  /** Not public, but the only place where version 2 has all events. */
  onevent(packet: { id?: number; data?: unknown[] }): void;
}
interface IoEngine extends Emitter {
  transport?: { name: string };
  readyState: string;
  close(): void;
}
interface IoManager extends Emitter {
  engine?: IoEngine;
  socket(namespace: string, options: object): IoSocket;
}
interface IoOptions {
  path: string;
  query: Record<string, string>;
  transports: string[];
  extraHeaders: Record<string, string>;
  agent: Agent;
  [option: string]: unknown;
}
type ManagerClass = new (uri: string, options: IoOptions) => IoManager;

/** Loaded when first used, so that they do not slow down the start of the app. */
const clients: Record<Settings['version'], () => Promise<ManagerClass>> = {
  v4: async () => (await import('socket.io-client')).Manager as unknown as ManagerClass,
  v3: async () => (await import('socket.io-client-v3')).Manager as unknown as ManagerClass,
  v2: async () => {
    const loaded = (await import('socket.io-client-v2')) as {
      default?: { Manager: ManagerClass };
      Manager?: ManagerClass;
    };
    const Manager = loaded.Manager ?? loaded.default?.Manager;
    if (!Manager) throw new Error('The Socket.IO client could not be loaded.');
    return Manager;
  },
};

/** These would be sent to the server as nothing, or break the connection. */
const reservedEvents = new Set([
  ...['connect', 'connect_error', 'disconnect', 'disconnecting'],
  ...['newListener', 'removeListener'],
  // Only version 2 uses these itself, but servers cannot use them either.
  ...['error', 'connect_timeout', 'connecting', 'ping', 'pong'],
  ...['reconnect', 'reconnect_error', 'reconnect_failed', 'reconnect_attempt', 'reconnecting'],
]);
const reservedInAll = 6;

export function isReservedEvent(event: string, version: Settings['version']): boolean {
  const names = [...reservedEvents];
  return (version === 'v2' ? names : names.slice(0, reservedInAll)).includes(event);
}

const transportNames: Record<string, string> = { polling: 'Polling', websocket: 'WebSocket' };
const nameOf = (transport: string | undefined) =>
  transportNames[transport ?? ''] ?? transport ?? 'unknown';

/** Old clients read the address with a slow expression, so it must be short. */
const MAX_ORIGIN = 300;
/** How long the last words may take. */
const GOODBYE_MS = 1_000;

export async function openSocketIO(input: LinkInput): Promise<Link> {
  const { request, network, cookies, signal, events } = input;
  const { connection, settings } = request;
  if (connection.type !== 'socketio') throw new Error('This is not a Socket.IO request.');
  const url = resolveUrl(request.url, request.pathVariables, 'socketio');
  if (url.origin.length > MAX_ORIGIN) {
    throw new InputError('input', 'The host name in the URL is too long.', '', ['Check the URL.']);
  }
  const headers = baseHeaders(request, input.credentials, network.userAgent, url);
  const own = headers.find(([name]) => /^(connection|upgrade|sec-websocket-.*)$/i.test(name))?.[0];
  if (own !== undefined) {
    throw new InputError('input', `The app sets the header “${own}” itself.`, '', [
      'Remove it from the Headers tab.',
    ]);
  }
  const namespace = namespaceOf(connection.namespace, url);
  const query = queryOf(url);
  const path = pathOf(connection.path);

  const [proxy, ca, client, saved, Manager] = await Promise.all([
    network.proxyFor(url),
    network.trustedCertificates(),
    url.protocol === 'https:' ? network.clientCertificateFor(url) : undefined,
    headerValue(headers, 'cookie') === undefined
      ? cookies.headerFor(new URL(path, url).href)
      : undefined,
    clients[connection.version](),
  ]);
  signal.throwIfAborted();

  const life = new AbortController();
  const handshake = createHandshakeAgent({
    target: url,
    open: () =>
      openConnection({
        ...{ target: url, tunnel: true, verifyTls: settings.verifyTls, signal: life.signal },
        ...{ proxy, ca, client, times: { start: performance.now() } },
      }),
    cookies: saved?.map(({ name, value }) => [name, value]),
    onCookies: (lines) => void cookies.store(new URL(path, url).href, lines),
  });
  const manager = new Manager(url.origin, {
    ...{ path, query, agent: handshake.agent, extraHeaders: asRecord(headers) },
    transports:
      connection.transports === 'both' ? ['polling', 'websocket'] : [connection.transports],
    // Otherwise version 2 uses the WebSocket of Node, which knows nothing of our agent.
    forceNode: true,
    // Trying again and giving up are up to the app.
    ...{ autoConnect: false, reconnection: false, timeout: false },
  });
  const failures: Failures = { settings: connection, handshake };
  // Before the socket exists, so that this hears first of problems on the way.
  const problem = Promise.withResolvers<never>();
  problem.promise.catch(() => undefined);
  const fail = (error: unknown) => problem.reject(describe(error, true, failures));
  manager.on('error', fail);
  manager.on('connect_error', fail);
  // The client closes before it tells that the server refused, so that gets to go first.
  manager.on('close', () => {
    setImmediate(() => fail(new Error('The server closed the connection.')));
  });
  const socket = manager.socket(
    namespace,
    connection.version === 'v2' ? {} : { auth: input.authPayload ?? {} },
  );
  const refuse = (error: unknown) => problem.reject(describe(error, false, failures));
  socket.on('connect_error', refuse);
  socket.on('error', refuse);

  let listensTo = connection.allEvents ? null : namesOf(input.listeners);
  const receive = (event: string, all: unknown[]) => {
    if (listensTo && !listensTo.has(event)) return;
    const asksReply = typeof all.at(-1) === 'function';
    const { data, isBinary, tags } = writeArguments(asksReply ? all.slice(0, -1) : all);
    // The app never replies, but it should be clear why a server might wait.
    const marks = { event, tags: asksReply ? [...tags, 'asks for a reply'] : tags };
    events.received(data, isBinary, marks);
  };
  if (socket.onAny) socket.onAny((event, ...args) => receive(event, args));
  else {
    socket.onevent = ({ id, data = [] }) => {
      const [event, ...args] = data;
      receive(String(event), id === undefined ? args : [...args, () => undefined]);
    };
  }

  const stop = () => {
    // Late problems have no one to tell.
    manager.engine?.on('error', () => undefined);
    if (manager.engine && manager.engine.readyState !== 'closed') manager.engine.close();
    life.abort();
    handshake.agent.destroy();
  };
  const opened = Promise.withResolvers<undefined>();
  socket.on('connect', () => opened.resolve(undefined));
  const abort = () => problem.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    socket.open();
    await Promise.race([opened.promise, problem.promise]);
  } catch (error) {
    stop();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }

  let isEnded = false;
  const info = (): Link['info'] => [
    ['Socket ID', socket.id ?? ''],
    ['Transport', nameOf(manager.engine?.transport?.name)],
    ...(namespace === '/' ? [] : ([['Namespace', namespace]] satisfies Link['info'])),
  ];
  manager.engine?.on('upgrade', (transport: { name: string }) => {
    if (isEnded || !socket.connected) return;
    events.note({ title: `Changed the transport to ${nameOf(transport.name)}` });
    events.info(info());
  });

  /** Acknowledgements that are still to come, by the number of their message. */
  const pending = new Map<number, NodeJS.Timeout>();
  const end = (ending: Ending) => {
    if (isEnded) return;
    isEnded = true;
    for (const timer of pending.values()) clearTimeout(timer);
    if (pending.size > 0) {
      const count = pending.size === 1 ? 'One message was' : `${pending.size} messages were`;
      events.note({ title: `${count} never acknowledged`, isError: true });
    }
    pending.clear();
    events.ended(ending);
  };
  /** Lets the last words go out. Without them, the server keeps waiting for us. */
  const sayGoodbye = async () => {
    const { engine } = manager;
    const closed = new Promise<void>((resolve) => {
      if (!engine || engine.readyState === 'closed') return resolve();
      engine.on('close', () => resolve());
      // While it changes its transport, this waits for that first.
      engine.close();
    });
    const timer = new Promise((resolve) => setTimeout(resolve, GOODBYE_MS));
    await Promise.race([closed.then(() => handshake.whenIdle()), timer]);
  };
  socket.on('disconnect', (reason: string) => {
    const isMeant = reason === 'io client disconnect' || reason === 'io server disconnect';
    void (isMeant ? sayGoodbye() : Promise.resolve()).then(() => {
      stop();
      end(endingOf(reason));
    });
  });

  const first = handshake.first();
  return {
    details: [
      ...info().map(([label, value]) => `${label}: ${value}`),
      `Client: ${connection.version}`,
      ...(first ? ['', `${first.status} ${first.statusText}`, writeHeaders(first.headers)] : []),
    ].join('\n'),
    info: info(),
    send: (message, seq) => {
      if (message.type !== 'socketio') throw new Error('This is not a Socket.IO message.');
      const { event, args, ackMs } = message;
      if (ackMs === null) socket.emit(event, ...args);
      else {
        let isLate = false;
        const timer = setTimeout(() => {
          isLate = true;
          pending.delete(seq);
          const title = `“${event}” was not acknowledged within ${ackMs / 1000} s`;
          events.note({ title, isError: true, replyTo: seq });
        }, ackMs);
        pending.set(seq, timer);
        socket.emit(event, ...args, (...reply: unknown[]) => {
          clearTimeout(timer);
          pending.delete(seq);
          if (isEnded) return;
          const { data, isBinary, tags } = writeArguments(reply);
          const mark = isLate ? 'late acknowledgement' : 'acknowledgement';
          events.received(data, isBinary, { event, tags: [mark, ...tags], replyTo: seq });
        });
      }
      return Promise.resolve();
    },
    listen: (listeners, allEvents) => (listensTo = allEvents ? null : namesOf(listeners)),
    close: () => void socket.disconnect(),
    destroy: stop,
  };
}

const namesOf = (listeners: LinkInput['listeners']): ReadonlySet<string> =>
  new Set(listeners.flatMap((l) => (l.type === 'socketio' && l.enabled ? [l.event.trim()] : [])));

/** The clients take each header once, so more of them are joined, as HTTP allows. */
function asRecord(headers: HeaderList): Record<string, string> {
  const joined = new Map<string, [name: string, value: string]>();
  for (const [name, value] of headers) {
    const known = joined.get(name.toLowerCase());
    const mark = /^cookie$/i.test(name) ? '; ' : ', ';
    joined.set(name.toLowerCase(), known ? [known[0], known[1] + mark + value] : [name, value]);
  }
  return Object.fromEntries(joined.values());
}

/** Empty means the path of the URL, as for the client itself. */
function namespaceOf(setting: string, url: URL): string {
  const typed = setting.trim();
  const inUrl = url.pathname === '/' ? '' : decodeURI(url.pathname);
  if (typed === '') return inUrl === '' ? '/' : inUrl;
  const namespace = typed.startsWith('/') ? typed : `/${typed}`;
  if (inUrl !== '' && inUrl !== namespace) {
    throw new InputError(
      'input',
      `The URL and the settings name different namespaces: “${inUrl}” and “${namespace}”.`,
      'In Socket.IO, the path of the URL is the namespace.',
      ['Remove one of them. The handshake path has its own field in the Settings tab.'],
    );
  }
  return namespace;
}

function pathOf(setting: string): string {
  const path = setting.trim() || '/socket.io';
  if (!/^[^\s?#]+$/.test(path)) {
    throw new InputError('input', `“${path}” is not a valid handshake path.`, '', [
      'Use a path such as “/socket.io” in the Settings tab.',
    ]);
  }
  return path.startsWith('/') ? path : `/${path}`;
}

/** Socket.IO keeps params as an object, so each name can be there once. */
function queryOf(url: URL): Record<string, string> {
  const query: Record<string, string> = Object.create(null) as Record<string, string>;
  const { query: typed } = splitUrl(url.href);
  for (const [name, value] of new URLSearchParams(typed)) {
    if (/^(EIO|transport|sid|t|b64|j)$/.test(name)) {
      throw new InputError('input', `Socket.IO uses the param “${name}” itself.`, '', [
        'Remove it from the Params tab, or give it another name.',
      ]);
    }
    if (name in query) {
      throw new InputError('input', `The param “${name}” is there twice.`, '', [
        'Socket.IO sends each param once. Remove one of them.',
      ]);
    }
    query[name] = value;
  }
  return { ...query };
}

/** Binary data inside other data, as text. */
function readable(value: unknown): unknown {
  const bytes = bytesOf(value);
  if (bytes) return { base64: bytes.toString('base64') };
  if (Array.isArray(value)) return value.map(readable);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, readable(inner)]));
}

function bytesOf(value: unknown): Buffer | undefined {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (!ArrayBuffer.isView(value)) return undefined;
  return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

/** One argument is shown as it is. More of them become a JSON list. */
export function writeArguments(args: readonly unknown[]): {
  data: Buffer;
  isBinary: boolean;
  tags: string[];
} {
  const json = (value: unknown) => Buffer.from(JSON.stringify(readable(value)) ?? 'null');
  if (args.length > 1) {
    return { data: json(args), isBinary: false, tags: [`${args.length} arguments`] };
  }
  if (args.length === 0) return { data: Buffer.alloc(0), isBinary: false, tags: [] };
  const [only] = args;
  const bytes = bytesOf(only);
  if (bytes) return { data: bytes, isBinary: true, tags: [] };
  return {
    data: typeof only === 'string' ? Buffer.from(only) : json(only),
    isBinary: false,
    tags: [],
  };
}

interface Failures {
  settings: Settings;
  handshake: HandshakeAgent;
}

const older = () =>
  new RefusedError(
    'The server uses Socket.IO version 2, which this client cannot talk to.',
    ['Choose version 2 of the client in the Settings tab.'],
    { isFinal: true },
  );

/** `isTransport` tells whether it went wrong on the way, before the server had a say. */
function describe(
  error: unknown,
  isTransport: boolean,
  { settings, handshake }: Failures,
): unknown {
  const problem = handshake.problem();
  if (problem) return problem;
  const { message, data } = readError(error);
  const first = handshake.first();
  const refusal = handshake.refusal();
  const isNewClient = settings.version !== 'v2';

  // The first packet of version 2 has its length in front.
  if (
    isNewClient &&
    (/v2\.x/.test(message) || (first?.body.slice(0, 40).indexOf('0{"sid"') ?? 0) > 0)
  ) {
    return older();
  }
  if (!isNewClient && refusal && /unsupported protocol version/i.test(refusal.body)) {
    return new RefusedError(
      'The server uses a newer Socket.IO, and does not accept clients of version 2.',
      ['Choose version 4 of the client in the Settings tab.'],
      { isFinal: true, answer: answerOf(refusal) },
    );
  }
  if (refusal) {
    const { status, statusText, headers, body } = refusal;
    return new RefusedError(
      `The server did not accept the connection. It answered ${`${status} ${statusText}`.trim()}.`,
      hintsFor(status, headerValue(headers, 'location'), settings),
      {
        isFinal: [400, 401, 403, 404, 405, 407, 426].includes(status) || status < 400,
        detail: body.replace(/\s+/g, ' ').trim().slice(0, 300),
        answer: answerOf(refusal),
      },
    );
  }
  if (!isTransport) {
    const extra = data === undefined ? '' : JSON.stringify(data, null, 2);
    const isNamespace = /^invalid namespace$/i.test(message);
    return new RefusedError(
      isNamespace
        ? 'The server does not have this namespace.'
        : `The server refused the connection${message === '' ? '.' : `: ${message}`}`,
      [
        isNamespace
          ? 'Check the namespace in the Settings tab, and the path of the URL.'
          : settings.version === 'v2'
            ? 'Check the params, headers and auth settings that the server expects.'
            : 'Check the auth payload in the Auth tab, and the params and headers.',
      ],
      {
        isFinal: true,
        detail: extra.replace(/\s+/g, ' ').slice(0, 300),
        answer: `${message === '' ? 'No reason was given.' : `Reason: ${message}`}${extra === '' ? '' : `\n\nData from the server:\n${extra}`}`,
      },
    );
  }
  return new InputError('network', 'No Socket.IO server answered at this address.', message, [
    `Check the URL, and the handshake path “${settings.path}” in the Settings tab.`,
    `If the server uses ${isNewClient ? 'version 2' : 'version 3 or 4'} of Socket.IO, choose that version there.`,
    ...(settings.transports === 'both' ? [] : ['Try both transports.']),
  ]);
}

/** Version 2 sends whatever the server gave, often only a text. */
function readError(error: unknown): { message: string; data: unknown } {
  if (error instanceof Error) {
    return { message: error.message, data: (error as Error & { data?: unknown }).data };
  }
  if (typeof error === 'string') return { message: error, data: undefined };
  const { message } = (error ?? {}) as { message?: unknown };
  return { message: typeof message === 'string' ? message : '', data: error };
}

const answerOf = ({
  status,
  statusText,
  headers,
  body,
}: NonNullable<ReturnType<HandshakeAgent['first']>>) =>
  `${`${status} ${statusText}`.trim()}\n${writeHeaders(headers)}${body === '' ? '' : `\n\n${body}`}`;

function hintsFor(status: number, location: string | undefined, settings: Settings): string[] {
  if (status === 401 || status === 403) {
    return ['Check the auth settings, headers and params of this request.'];
  }
  if (status >= 300 && status < 400 && location)
    return [`Use the address it points to: ${location}`];
  if (status === 404) {
    return [`Check the handshake path “${settings.path}” in the Settings tab, and the URL.`];
  }
  if (status >= 500) return ['Try again later, or check the server’s log.'];
  return [
    'Check that the URL points to a Socket.IO server.',
    'If the server uses another version of Socket.IO, choose that version in the Settings tab.',
  ];
}

const endings: Record<string, [title: string, meaning: string]> = {
  'ping timeout': ['The server stopped answering.', 'It did not send a ping in time.'],
  'transport close': ['The connection was lost.', 'The transport was closed.'],
  'transport error': ['The connection was lost.', 'The transport had an error.'],
  'parse error': ['The server sent something that is not valid.', 'It could not be read.'],
};

function endingOf(reason: string): Ending {
  const details = `Reason: ${reason}`;
  if (reason === 'io client disconnect') {
    return { title: 'Disconnected', details, failure: null, isFinal: true };
  }
  if (reason === 'io server disconnect') {
    // It was meant, so the client does not come back by itself either.
    return { title: 'The server disconnected this client', details, failure: null, isFinal: true };
  }
  const [title, detail] = endings[reason] ?? ['The connection was lost.', reason];
  const hints = ['Check that the server is still running, and check your network.'];
  return { title, details, failure: { kind: 'network', title, detail, hints }, isFinal: false };
}
