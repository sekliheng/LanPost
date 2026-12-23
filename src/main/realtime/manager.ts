import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { APP_NAME } from '../../shared/app.ts';
import { emptyAuth } from '../../shared/auth.ts';
import type { Failure } from '../../shared/http.ts';
import type { IpcInput } from '../../shared/ipc.ts';
import {
  canSendClose,
  isReasonTooLong,
  MAX_CLOSE_REASON,
} from '../../shared/realtime/closeCodes.ts';
import {
  isOpenPhase,
  type ConnectionSnapshot,
  type ConnectionStatus,
  type LogEntry,
  type MessageDetail,
  type Phase,
} from '../../shared/realtime/connection.ts';
import {
  emptyConnections,
  type Listener,
  type Outgoing,
  type RequestType,
} from '../../shared/realtime/request.ts';
import { topicProblem } from '../../shared/realtime/topics.ts';
import type { Resolver } from '../../shared/resolveRequest.ts';
import { badgeOf, typeOf, type RequestContent } from '../../shared/requests.ts';
import { proxyOrigin, type Network } from '../http/engine.ts';
import { CancelledError, describeFailure, InputError, TimeoutError } from '../http/errors.ts';
import { Masker } from '../http/mask.ts';
import type { OAuthService } from '../http/oauth.ts';
import {
  checkProblems,
  createResolver,
  missingSecret,
  prepareRequest,
  readSecret,
} from '../http/prepare.ts';
import { AppError } from '../services/errors.ts';
import type { Services } from '../services/index.ts';
import { AUTH_FIELD } from '../services/localValues.ts';
import type {
  CloseWith,
  Ending,
  Link,
  LinkEvents,
  LinkInput,
  LiveListener,
  Note,
  ReadyMessage,
} from './adapter.ts';
import { RefusedError } from './adapter.ts';
import { MessageLog, type Marks } from './log.ts';
import { openMqtt } from './mqtt.ts';
import { encodePayload, fillAuthPayload, readAuthPayload, readyMessage } from './payload.ts';
import { openSocketIO, writeArguments } from './socketio.ts';
import { openWebSocket } from './websocket.ts';

type LiveType = Exclude<RequestType, 'http'>;
const adapters: Record<LiveType, (input: LinkInput) => Promise<Link>> = {
  websocket: openWebSocket,
  socketio: openSocketIO,
  mqtt: openMqtt,
};

export interface ConnectionTools {
  services: Services;
  network: Network;
  oauth: OAuthService;
}

interface Timing {
  /** Messages go to the window together, so that a busy server does not flood it. */
  batchMs: number;
  /** The wait before trying again doubles from the first to the second number. */
  retryMs: [first: number, longest: number];
  /** A connection that lasted this long counts as a success, so counting starts again. */
  stableMs: number;
}
const normal: Timing = { batchMs: 50, retryMs: [1_000, 30_000], stableMs: 10_000 };

type OpenInput = IpcInput<'connections:open'>;
type EventChoice = Pick<IpcInput<'connections:listen'>, 'allEvents' | 'listeners'>;

/** Holds the open connections of all tabs, one for each. */
export class ConnectionManager {
  readonly #tools: ConnectionTools;
  readonly #timing: Timing;
  readonly #sessions = new Map<string, Session>();
  /** Closing takes a moment, also after the tab is gone. */
  readonly #ending = new Set<Session>();

  constructor(tools: ConnectionTools, timing: Partial<Timing> = {}) {
    this.#tools = tools;
    this.#timing = { ...normal, ...timing };
  }

  open(input: OpenInput): void {
    if (typeOf(input.request) === 'http') {
      throw new AppError('invalid_input', 'An HTTP request is sent, not connected.');
    }
    let session = this.#sessions.get(input.tabId);
    if (!session) {
      session = new Session(input.tabId, this.#tools, this.#timing);
      this.#sessions.set(input.tabId, session);
    }
    session.open(input);
  }

  close(tabId: string, how: CloseWith): void {
    if (how.code !== undefined && !canSendClose(how.code)) {
      throw new AppError('invalid_input', 'Use the code 1000, or one from 3000 to 4999.');
    }
    if (how.reason && isReasonTooLong(how.reason)) {
      throw new AppError('invalid_input', `The reason can hold up to ${MAX_CLOSE_REASON} bytes.`);
    }
    this.#sessions.get(tabId)?.close(how);
  }

  listen(tabId: string, choice: EventChoice): Promise<void> {
    return this.#sessions.get(tabId)?.listen(choice) ?? Promise.resolve();
  }

  send(tabId: string, message: Outgoing): Promise<void> {
    const session = this.#sessions.get(tabId);
    if (!session) throw notConnected();
    return session.send(message);
  }

  list(): ConnectionSnapshot[] {
    return [...this.#sessions.values()].map((session) => session.snapshot());
  }

  release(tabId: string): void {
    const session = this.#sessions.get(tabId);
    if (!session) return;
    this.#sessions.delete(tabId);
    this.#ending.add(session);
    void session.stop().finally(() => this.#ending.delete(session));
  }

  clear(tabId: string): void {
    this.#sessions.get(tabId)?.clear();
  }

  search(tabId: string, text: string, after: number): Promise<number[]> {
    return this.#sessions.get(tabId)?.log.search(text, after) ?? Promise.resolve([]);
  }

  message(tabId: string, seq: number): MessageDetail {
    const detail = this.#sessions.get(tabId)?.log.detail(seq);
    if (!detail) throw gone();
    return detail;
  }

  async saveMessage(tabId: string, seq: number, path: string): Promise<void> {
    const found = this.#sessions.get(tabId)?.log.find(seq);
    if (!found) throw gone();
    await writeFile(path, found.data);
  }

  /** A name for the file of a message, or undefined if it is gone. */
  nameFor(tabId: string, seq: number): string | undefined {
    const found = this.#sessions.get(tabId)?.log.find(seq);
    if (!found) return undefined;
    const isJson = !found.entry.isBinary && /^\s*[[{]/.test(found.entry.preview);
    return `message-${seq}.${found.entry.isBinary ? 'bin' : isJson ? 'json' : 'txt'}`;
  }

  async exportLog(tabId: string, path: string): Promise<void> {
    const session = this.#sessions.get(tabId);
    if (!session) throw gone();
    const file = createWriteStream(path);
    const written = finished(file);
    // It is awaited below. Until then, a full disk must not count as a crash.
    written.catch(() => undefined);
    for (const text of session.log.asJson()) {
      if (file.destroyed) break;
      if (!file.write(text)) await Promise.race([once(file, 'drain'), written]);
    }
    file.end();
    await written;
  }

  /** Says goodbye to every server. */
  async stopAll(): Promise<void> {
    const sessions = [...this.#sessions.values()];
    this.#sessions.clear();
    await Promise.all([...sessions, ...this.#ending].map((session) => session.stop()));
  }
}

const notConnected = () => new AppError('not_allowed', 'Connect first, then send.');
const gone = () => new AppError('not_found', 'This message is no longer in the log.');

/** The connection of one tab, with its log. */
class Session {
  readonly log = new MessageLog();
  readonly #tabId: string;
  readonly #tools: ConnectionTools;
  readonly #timing: Timing;
  #limit = 0;
  #status: ConnectionStatus = {
    ...{ phase: 'disconnected', since: Date.now(), retry: null, info: [], failure: null },
    subscriptions: [],
  };
  #input: OpenInput | undefined;
  #link: Link | undefined;
  /** Set while connecting or waiting to try again. */
  #attempt: AbortController | undefined;
  #retryTimer: NodeJS.Timeout | undefined;
  #tries = 0;
  #openedAt = 0;
  #openedUrl = '';
  #isClosing = false;
  #added: LogEntry[] = [];
  #flushTimer: NodeJS.Timeout | undefined;
  #whenIdle: (() => void)[] = [];

  constructor(tabId: string, tools: ConnectionTools, timing: Timing) {
    this.#tabId = tabId;
    this.#tools = tools;
    this.#timing = timing;
  }

  snapshot(): ConnectionSnapshot {
    // What waits to be sent is in here already.
    this.#added = [];
    const { entries, dropped } = this.log;
    return { tabId: this.#tabId, status: this.#status, entries, dropped };
  }

  open(input: OpenInput): void {
    if (isOpenPhase(this.#status.phase)) {
      throw new AppError('not_allowed', 'This tab is connected already. Disconnect first.');
    }
    this.#input = input;
    this.#limit = this.#tools.services.settings.get().messageLimit;
    this.#tries = 0;
    this.#isClosing = false;
    void this.#connect();
  }

  close(how: CloseWith): void {
    if (!isOpenPhase(this.#status.phase) || this.#isClosing) return;
    this.#isClosing = true;
    clearTimeout(this.#retryTimer);
    if (this.#link) {
      this.#setStatus('disconnecting', { info: this.#status.info });
      this.#link.close(how);
    } else if (this.#attempt) this.#attempt.abort(new CancelledError('Cancelled'));
    else {
      this.#event('Stopped trying to reconnect.');
      this.#setStatus('disconnected');
    }
  }

  /** Closes the connection, and waits until it has ended. */
  stop(): Promise<void> {
    if (!isOpenPhase(this.#status.phase)) return Promise.resolve();
    const ended = new Promise<void>((resolve) => this.#whenIdle.push(resolve));
    this.close({});
    return ended;
  }

  clear(): void {
    this.log.clear();
    this.#added = [];
    this.#flush();
  }

  async send(message: Outgoing): Promise<void> {
    const { services } = this.#tools;
    if (!this.#link || !this.#input || this.#isClosing) throw notConnected();
    const { connection } = this.#input.request;
    if (message.type !== connection.type) {
      throw new AppError('invalid_input', 'This message is for another type of connection.');
    }
    const { projectId } = this.#placeOf(this.#input);
    const resolver = await createResolver(services, projectId);
    const ready = await readyMessage(message, connection, resolver, (id) =>
      services.localValues.getFilePath(id),
    );
    try {
      checkProblems(resolver.problems);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      const { title, detail, hints } = error.failure;
      throw new AppError('invalid_input', [title, detail, hints[0]].filter(Boolean).join(' '));
    }
    // It may have been closed in the meantime.
    const link = this.#link as Link | undefined;
    if (!link) throw notConnected();
    const masker = new Masker(resolver.secrets);
    const { data, isBinary, ...marks } = shownAs(ready, connection, masker);
    const shown = isBinary ? data : Buffer.from(masker.text(data.toString()));
    // Logged first, because the answer can arrive before the sending is confirmed.
    const { seq } = this.#addMessage('sent', shown, isBinary, marks);
    try {
      await link.send(ready, seq);
    } catch (error) {
      this.#event('The last message was not sent.', (error as Error).message, true);
      throw new AppError('internal', `The message was not sent. ${(error as Error).message}`);
    }
  }

  /** Applies at once, and to the next connection as well. */
  async listen({ allEvents, listeners }: EventChoice): Promise<void> {
    const input = this.#input;
    if (!input) return;
    const old = input.request.connection;
    const connection = old.type === 'socketio' ? { ...old, allEvents } : old;
    this.#input = { ...input, request: { ...input.request, connection, listeners } };
    const { projectId } = this.#placeOf(input);
    const resolver = await createResolver(this.#tools.services, projectId);
    this.#link?.listen?.(fillListeners(listeners, resolver), allEvents);
  }

  #placeOf({ requestId, projectId }: OpenInput) {
    const { library } = this.#tools.services;
    return (requestId && library.placeOf(requestId)) || { projectId, folderId: null };
  }

  async #connect(): Promise<void> {
    const input = this.#input;
    if (!input) return;
    const isRetry = this.#tries > 0;
    if (!isRetry) this.#setStatus('connecting');
    const { services, network, oauth } = this.#tools;
    const { request, workspaceId } = input;
    const { timeoutMs } = request.settings;
    const controller = new AbortController();
    this.#attempt = controller;
    const timer =
      timeoutMs === 0
        ? undefined
        : setTimeout(() => controller.abort(new TimeoutError('Timed out')), timeoutMs);
    const { signal } = controller;
    const startedAt = Date.now();
    let secrets: ReadonlySet<string> = new Set();
    let proxy: string | undefined;
    let url = request.url;

    // What arrives before the link is ready waits, so that "Connected" comes first.
    let waiting: (() => void)[] | undefined = [];
    const later = (work: () => void) => (waiting ? void waiting.push(work) : work());
    const events: LinkEvents = {
      received: (data, isBinary, marks) =>
        later(() => void this.#addMessage('received', data, isBinary, marks)),
      note: ({ title, details = '', isError = false, replyTo }: Note) =>
        later(() => {
          const masker = new Masker(secrets);
          this.#event(masker.text(title), masker.text(details), isError, replyTo);
        }),
      info: (info) =>
        later(() => {
          this.#status = { ...this.#status, info };
          this.#flush();
        }),
      tags: (seq, tags) =>
        later(() => {
          const entry = this.log.setTags(seq, tags);
          if (entry) this.#show(entry);
        }),
      subscriptions: (subscriptions) =>
        later(() => {
          this.#status = { ...this.#status, subscriptions };
          this.#flush();
        }),
      ended: (ending) => later(() => this.#ended(ending, input)),
    };
    try {
      const place = this.#placeOf(input);
      const resolver = await createResolver(services, place.projectId);
      const { connection } = request;
      const fill = (text: string) => resolver.text(text);
      const filled = fillConnection(connection, fill, this.#ownClientId(input));
      const isAll = connection.type === 'socketio' && connection.allEvents;
      // Those that are off, or not used, may name variables that do not exist.
      const used = isAll ? [] : request.listeners.filter((listener) => listener.enabled);
      const listeners = fillListeners(used, resolver);
      let prepared;
      let authPayload: object | undefined;
      let login: LinkInput['login'];
      let will: LinkInput['will'];
      try {
        const payload = await this.#authPayloadOf(connection, resolver);
        login = await this.#loginOf(request, resolver);
        will = await readWill(connection, resolver);
        const isMqtt = connection.type === 'mqtt';
        const plain = isMqtt ? { ...request, auth: emptyAuth.none } : request;
        prepared = await prepareRequest(services, oauth, resolver, plain, place, signal);
        // Only now, when it is known that every variable had a value.
        authPayload = readAuthPayload(payload, resolver);
      } finally {
        secrets = resolver.secrets;
      }
      signal.throwIfAborted();
      url = prepared.request.url;
      const type = typeOf(request) as LiveType;
      const link = await adapters[type]({
        ...{ credentials: prepared.credentials, signal, events, authPayload, listeners },
        ...{ login, will },
        request: { ...prepared.request, connection: filled },
        network: {
          ...network,
          proxyFor: async (target) => {
            const found = await network.proxyFor(target);
            proxy = found && proxyOrigin(found);
            return found;
          },
        },
        cookies: {
          headerFor: (address) => services.cookies.headerFor(workspaceId, address),
          store: (address, headers) => services.cookies.store(workspaceId, address, headers),
        },
      });
      if (signal.aborted) {
        link.destroy();
        throw signal.reason;
      }
      const masker = new Masker(secrets);
      this.#link = link;
      this.#openedAt = Date.now();
      this.#openedUrl = masker.text(url);
      const via = proxy === undefined ? '' : ` through the proxy ${proxy}`;
      this.#event(`Connected to ${this.#openedUrl}${via}`, masker.text(link.details));
      this.#setStatus('connected', { info: link.info });
      const early = waiting;
      waiting = undefined;
      for (const work of early) work();
    } catch (error) {
      const cause = signal.aborted ? (signal.reason as unknown) : error;
      if (cause instanceof CancelledError || this.#isClosing) {
        this.#event('Connecting was cancelled.');
        this.#setStatus('disconnected');
        return;
      }
      const masker = new Masker(secrets);
      const described = masker.failure(describeFailure(cause, { url, timeoutMs, proxy }));
      const failure = typeOf(request) === 'websocket' ? asLive(described) : described;
      const answer = cause instanceof RefusedError ? masker.text(cause.answer) : '';
      if (!isRetry) this.#addToHistory(input, masker.text(url), startedAt, 0, failure);
      this.#event(
        `Could not connect. ${failure.title}`,
        answer || [failure.detail, ...failure.hints].filter(Boolean).join('\n'),
        true,
      );
      const isFinal =
        ['input', 'file', 'tls'].includes(failure.kind) ||
        (cause instanceof RefusedError && cause.isFinal);
      this.#tryAgain(input, failure, isFinal);
    } finally {
      clearTimeout(timer);
      if (this.#attempt === controller) this.#attempt = undefined;
    }
  }

  /**
   * A broker disconnects a client when another one comes with the same ID. So each computer has
   * its own for each request, which stays the same for sessions that go on.
   */
  #ownClientId({ requestId, tabId }: OpenInput): string {
    const { localActor } = this.#tools.services;
    const hash = createHash('sha256')
      .update(`${localActor.deviceId}:${requestId ?? tabId}`)
      .digest('hex');
    // Some brokers only take 23 characters.
    return `${APP_NAME.toLowerCase()}-`.slice(0, 11) + hash.slice(0, 12);
  }

  /** The user name and password for a broker. They are never taken from the project. */
  async #loginOf(
    { connection, auth }: RequestContent,
    resolver: Resolver,
  ): Promise<LinkInput['login']> {
    if (connection.type !== 'mqtt' || auth.type !== 'basic') return undefined;
    const username = resolver.text(auth.username);
    const { localValues } = this.#tools.services;
    return {
      username,
      password: await readSecret(auth.password, 'password', resolver, localValues),
    };
  }

  /** With variables filled in. Empty if there is none. */
  async #authPayloadOf(
    connection: RequestContent['connection'],
    resolver: Resolver,
  ): Promise<string> {
    if (connection.type !== 'socketio' || connection.version === 'v2') return '';
    const { text, secretId } = connection.authPayload;
    if (secretId === null) return fillAuthPayload(text, resolver);
    const { localValues } = this.#tools.services;
    const saved = await localValues.getSecret(secretId, AUTH_FIELD);
    if (saved === undefined) throw missingSecret('auth payload');
    return fillAuthPayload(saved, resolver);
  }

  #ended({ title, details, failure, isFinal }: Ending, input: OpenInput): void {
    if (!this.#link) return;
    this.#link = undefined;
    const lasted = Date.now() - this.#openedAt;
    if (lasted >= this.#timing.stableMs) this.#tries = 0;
    // What the user asked for is not a failure.
    const shown = this.#isClosing ? null : failure;
    this.#event(title, details, shown !== null);
    this.#addToHistory(input, this.#openedUrl, this.#openedAt, lasted, shown);
    if (this.#isClosing) this.#setStatus('disconnected');
    else this.#tryAgain(input, failure, isFinal);
  }

  #tryAgain({ request }: OpenInput, failure: Failure | null, isFinal: boolean): void {
    const { connection } = request;
    const retry = connection.type === 'http' ? undefined : connection.retry;
    const canRetry = retry?.enabled === true && !isFinal && !this.#isClosing;
    if (!canRetry || this.#tries >= retry.maxAttempts) {
      if (canRetry) this.#event(`Gave up after ${this.#tries} attempts.`, '', true);
      this.#setStatus(failure ? 'error' : 'disconnected', { failure });
      return;
    }
    const [first, longest] = this.#timing.retryMs;
    const wait = Math.min(first * 2 ** this.#tries, longest);
    this.#tries++;
    this.#setStatus('reconnecting', {
      failure,
      retry: {
        attempt: this.#tries,
        maxAttempts: retry.maxAttempts,
        at: Date.now() + wait,
      },
    });
    this.#retryTimer = setTimeout(() => void this.#connect(), wait);
  }

  #setStatus(
    phase: Phase,
    { retry = null, info = [], failure = null, subscriptions = [] }: Partial<ConnectionStatus> = {},
  ): void {
    this.#status = { phase, since: Date.now(), retry, info, failure, subscriptions };
    this.#flush();
    if (isOpenPhase(phase)) return;
    for (const resolve of this.#whenIdle.splice(0)) resolve();
  }

  #addMessage(
    kind: 'sent' | 'received',
    data: Buffer,
    isBinary: boolean,
    marks: Marks = {},
  ): LogEntry {
    const entry = this.log.add(kind, data, isBinary, this.#limit, marks);
    this.#show(entry);
    return entry;
  }

  #event(title: string, details = '', isError = false, replyTo?: number): void {
    this.#show(this.log.addEvent(title, details, isError, this.#limit, replyTo));
  }

  #show(entry: LogEntry): void {
    this.#added.push(entry);
    this.#flushTimer ??= setTimeout(() => this.#flush(), this.#timing.batchMs);
  }

  #flush(): void {
    clearTimeout(this.#flushTimer);
    this.#flushTimer = undefined;
    const { firstSeq, dropped } = this.log;
    const added = this.#added.filter(({ seq }) => seq >= firstSeq);
    this.#added = [];
    this.#tools.services.events.emit({
      ...{ type: 'connection', tabId: this.#tabId, status: this.#status },
      ...{ added, firstSeq, dropped },
    });
  }

  /** The connection only. Messages are never kept. */
  #addToHistory(
    { workspaceId, requestId, request }: OpenInput,
    url: string,
    sentAt: number,
    durationMs: number,
    failure: Failure | null,
  ): void {
    const { history, localActor } = this.#tools.services;
    const saved: RequestContent = {
      ...{ ...request, messages: [] },
      connection: withoutWill(request.connection),
    };
    history.add(
      {
        ...{ workspaceId, requestId, sentAt, url, durationMs },
        ...{ type: typeOf(request), method: badgeOf(request) },
        ...{ status: null, error: failure?.title ?? null, sizeBytes: null },
      },
      saved,
      localActor,
    );
  }
}

/** Fills in the variables of settings that only one type has. */
function fillConnection(
  connection: RequestContent['connection'],
  fill: (text: string) => string,
  ownClientId: string,
): RequestContent['connection'] {
  if (connection.type === 'http') return connection;
  if (connection.type === 'websocket') {
    return { ...connection, subprotocols: fill(connection.subprotocols) };
  }
  if (connection.type === 'mqtt') {
    return { ...connection, clientId: fill(connection.clientId).trim() || ownClientId };
  }
  const { namespace, path } = connection;
  return { ...connection, namespace: fill(namespace), path: fill(path) };
}

/** A variable that does not exist, or not yet while it is being typed, only stops its own entry. */
function fillListeners(listeners: readonly Listener[], resolver: Resolver): LiveListener[] {
  return listeners.map((listener) => {
    const before = resolver.problems.length;
    const filled =
      listener.type === 'mqtt'
        ? { ...listener, topic: resolver.text(listener.topic).trim() }
        : { ...listener, event: resolver.text(listener.event).trim() };
    const problem = resolver.problems[before];
    return problem ? { ...filled, problem: `The variable “${problem.name}” has no value` } : filled;
  });
}

async function readWill(
  connection: RequestContent['connection'],
  resolver: Resolver,
): Promise<LinkInput['will']> {
  if (connection.type !== 'mqtt' || !connection.will.enabled) return undefined;
  const { payload, qos, retain } = connection.will;
  const topic = resolver.text(connection.will.topic).trim();
  const wrong = (reason: string) =>
    new InputError('input', 'The last will cannot be sent like this.', reason, [
      'Correct it in the Last will tab, or turn it off.',
    ]);
  const problem = topicProblem(topic);
  if (problem) throw wrong(problem);
  try {
    const { data } = await encodePayload(payload, resolver, () => undefined);
    return { topic, qos, retain, data };
  } catch (error) {
    throw error instanceof AppError ? wrong(error.message) : error;
  }
}

/** It can hold anything, like messages, which are not kept either. */
const withoutWill = (connection: RequestContent['connection']): RequestContent['connection'] =>
  connection.type === 'mqtt' ? { ...connection, will: emptyConnections.mqtt.will } : connection;

/** What the log shows of a message that is sent, without secrets. */
function shownAs(
  ready: ReadyMessage,
  connection: RequestContent['connection'],
  masker: Masker,
): Marks & { data: Buffer; isBinary: boolean } {
  switch (ready.type) {
    case 'websocket':
      return { data: ready.data, isBinary: ready.isBinary };
    case 'socketio':
      return { event: masker.text(ready.event), ...writeArguments(ready.args) };
    case 'mqtt': {
      const { topic, data, isBinary, qos, retain, properties } = ready;
      const { contentType, responseTopic, correlationData, expirySeconds, user } = properties;
      const isNew = connection.type === 'mqtt' && connection.version === '5.0';
      const facts: [string, string][] = [
        ['Content type', contentType],
        ['Response topic', responseTopic],
        ['Correlation data', correlationData],
        ['Expires after', expirySeconds === 0 ? '' : `${expirySeconds} s`],
        ...user.map(({ key, value }): [string, string] => [key, value]),
      ];
      return {
        ...{ data, isBinary, event: masker.text(topic) },
        tags: [`QoS ${qos}`, ...(retain ? ['retain'] : [])],
        facts: isNew
          ? facts
              .filter(([, value]) => value !== '')
              .map(([name, value]) => [name, masker.text(value).slice(0, 1_000)])
          : [],
      };
    }
  }
}

/** The same advice, with addresses as they are written for this type. */
function asLive(failure: Failure): Failure {
  const change = (text: string) => text.replace(/\bhttp(s?):\/\//g, 'ws$1://');
  return { ...failure, title: change(failure.title), hints: failure.hints.map(change) };
}
