import type { Duplex } from 'node:stream';
import type { IConnackPacket, IDisconnectPacket, IPublishPacket, MqttClient } from 'mqtt';
import { createWebSocketStream } from 'ws';
import { connectReason, isPassing, meaningOfReason } from '../../shared/realtime/reasonCodes.ts';
import type { SubscriptionState } from '../../shared/realtime/connection.ts';
import type { ConnectionOf, ListenerOf } from '../../shared/realtime/request.ts';
import { filterProblem, matchesTopic } from '../../shared/realtime/topics.ts';
import { resolveUrl } from '../../shared/url.ts';
import { openConnection } from '../http/connect.ts';
import {
  RefusedError,
  type Ending,
  type Fact,
  type Link,
  type LinkInput,
  type LiveListener,
  type MessageMarks,
} from './adapter.ts';
import { openSocket } from './websocket.ts';

type Settings = ConnectionOf<'mqtt'>;
type Subscription = ListenerOf<'mqtt'> & Pick<LiveListener, 'problem'>;

/** How long the broker has for the last confirmations. */
const GOODBYE_MS = 1_500;
/** Longer properties are cut in the log. */
const MAX_FACT = 1_000;
const MAX_FACTS = 50;

export async function openMqtt(input: LinkInput): Promise<Link> {
  const { request, signal, events, login } = input;
  const { connection } = request;
  if (connection.type !== 'mqtt') throw new Error('This is not an MQTT request.');
  const isNew = connection.version === '5.0';
  const url = resolveUrl(request.url, request.pathVariables, 'mqtt');
  const inUrl = [url.username, url.password].map(decodeURIComponent);
  // They go to the broker, not into the handshake of a WebSocket.
  url.username = '';
  url.password = '';
  const [username = '', password = ''] = login ? [login.username, login.password] : inUrl;

  // Loaded when first used, so that it does not slow down the start of the app.
  const { MqttClient: Client } = await import('mqtt');
  const stream = await openStream(input, url);
  if (signal.aborted) {
    stream.destroy();
    throw signal.reason;
  }
  const { will } = input;
  const client = new Client(() => stream as never, {
    protocolId: 'MQTT',
    protocolVersion: isNew ? 5 : 4,
    clientId: connection.clientId,
    clean: connection.clean,
    keepalive: connection.keepAliveSeconds,
    ...(username !== '' && { username }),
    ...(password !== '' && { password }),
    ...(will && { will: { ...will, payload: will.data } }),
    ...(isNew && { properties: { sessionExpiryInterval: connection.sessionExpirySeconds } }),
    // Trying again and giving up are up to the app.
    ...{ reconnectPeriod: 0, connectTimeout: 2_147_483_647, resubscribe: false },
    queueQoSZero: false,
  });

  const subscriptions = new Subscriptions(client, input);
  // A broker can send what it kept for us right after its answer.
  client.on('message', (topic, payload, packet) => {
    const color = subscriptions.colorFor(topic);
    const marks: MessageMarks = {
      ...{ event: topic, facts: factsOf(packet) },
      tags: [`QoS ${packet.qos}`, ...(packet.retain ? ['retained'] : [])],
      ...(color && { color }),
    };
    events.received(payload, !isText(payload), marks);
  });

  let problem: Error | undefined;
  let goodbye: IDisconnectPacket | undefined;
  client.on('disconnect', (packet) => (goodbye = packet));
  const answer = Promise.withResolvers<IConnackPacket>();
  client.once('connect', answer.resolve);
  client.on('error', (error) => {
    problem = error;
    answer.reject(describe(error, connection));
  });
  client.once('close', () => answer.reject(describe(problem, connection)));
  const abort = () => answer.reject(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  let connack: IConnackPacket;
  try {
    connack = await answer.promise;
  } catch (error) {
    client.end(true);
    stream.destroy();
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }

  /** Messages that the broker has not confirmed. */
  const pending = new Set<number>();
  let isEnded = false;
  let isClosing = false;
  const end = () => {
    if (isEnded) return;
    isEnded = true;
    if (pending.size > 0) {
      const title =
        pending.size === 1
          ? 'One message was never confirmed'
          : `${pending.size} messages were never confirmed`;
      events.note({ title, isError: true });
    }
    pending.clear();
    events.ended(endingOf({ isClosing, goodbye, problem }));
  };
  client.once('close', end);
  subscriptions.change(input.listeners);

  const given = connack.properties?.assignedClientIdentifier;
  const clientId = given ?? connection.clientId;
  return {
    details: describeAnswer(connack, connection, clientId),
    info: [
      ['Client ID', clientId],
      ...(connack.sessionPresent ? ([['Session', 'continued']] satisfies Link['info']) : []),
    ],
    send: (message, seq) => {
      if (message.type !== 'mqtt') throw new Error('This is not an MQTT message.');
      const { topic, data, qos, retain, properties } = message;
      const tags = [`QoS ${qos}`, ...(retain ? ['retain'] : [])];
      if (qos > 0) pending.add(seq);
      return new Promise((resolve, reject) => {
        const options = { qos, retain, ...(isNew && { properties: propertiesFor(properties) }) };
        client.publish(topic, data, options, (error, packet) => {
          if (qos === 0) return error ? reject(error) : resolve();
          if (!pending.delete(seq)) return;
          if (error) {
            const { code } = error as { code?: unknown };
            const reason = typeof code === 'number' ? meaningOfReason(code) : error.message;
            events.tags(seq, [...tags, 'refused']);
            const title = `The broker refused the message to “${topic}”. ${reason}.`;
            events.note({ title, isError: true, replyTo: seq });
            return;
          }
          const isAlone = (packet as { reasonCode?: number } | undefined)?.reasonCode === 16;
          events.tags(seq, [...tags, 'confirmed', ...(isAlone ? ['no subscribers'] : [])]);
        });
        if (qos > 0) resolve();
      });
    },
    listen: (listeners) => subscriptions.change(listeners),
    close: () => {
      isClosing = true;
      client.end();
      // It waits for confirmations, which may never come.
      const timer = setTimeout(() => {
        client.end(true);
        stream.destroy();
        end();
      }, GOODBYE_MS);
      client.once('close', () => clearTimeout(timer));
    },
    destroy: () => {
      client.end(true);
      stream.destroy();
    },
  };
}

async function openStream(input: LinkInput, url: URL): Promise<Duplex> {
  const { request, network, signal } = input;
  if (/^wss?:$/.test(url.protocol)) {
    const { ws } = await openSocket({ ...input, credentials: [] }, url, ['mqtt']);
    return createWebSocketStream(ws);
  }
  // Proxies are made for web traffic, so these go straight to the broker.
  const target = new URL(url.href.replace(/^mqtt/, 'http'));
  const isTls = target.protocol === 'https:';
  return openConnection({
    ...{ target, tunnel: true, proxy: undefined, signal, protocols: [] },
    verifyTls: request.settings.verifyTls,
    ca: await network.trustedCertificates(),
    client: isTls ? await network.clientCertificateFor(target) : undefined,
    times: { start: performance.now() },
  });
}

/** Keeps what the broker sends us in line with the list of the request. */
class Subscriptions {
  readonly #client: MqttClient;
  readonly #events: LinkInput['events'];
  /** By topic filter, because the broker knows them by that. */
  #wanted = new Map<string, Subscription>();
  readonly #active = new Map<string, { asked: number; granted: number | null; problem: string }>();
  #list: Subscription[] = [];
  #work = Promise.resolve();

  constructor(client: MqttClient, { events }: LinkInput) {
    this.#client = client;
    this.#events = events;
  }

  colorFor(topic: string): Subscription['color'] | undefined {
    return this.#list.find((s) => !problemOf(s) && matchesTopic(s.topic, topic))?.color;
  }

  change(listeners: readonly LiveListener[]): void {
    this.#list = listeners.filter((l) => l.type === 'mqtt' && l.enabled) as Subscription[];
    this.#wanted = new Map();
    for (const subscription of this.#list) {
      const { topic } = subscription;
      if (problemOf(subscription) === null && !this.#wanted.has(topic)) {
        this.#wanted.set(topic, subscription);
      }
    }
    // One at a time, so that quick changes end with what was chosen last.
    this.#work = this.#work.then(() => this.#sync());
  }

  async #sync(): Promise<void> {
    for (const [topic, { asked }] of [...this.#active]) {
      if (this.#wanted.get(topic)?.qos === asked) continue;
      const isGone = !this.#wanted.has(topic);
      this.#active.delete(topic);
      const error = await new Promise<Error | null>((resolve) => {
        this.#client.unsubscribe(topic, (cause) => resolve((cause as Error | undefined) ?? null));
      });
      if (!this.#client.connected) return;
      if (error) {
        this.#events.note({ title: `Could not unsubscribe from “${topic}”`, isError: true });
      } else if (isGone) this.#events.note({ title: `Unsubscribed from “${topic}”` });
    }
    this.#report();
    // All at once, as there can be many.
    await Promise.all(
      [...this.#wanted]
        .filter(([topic]) => !this.#active.has(topic))
        .map(([topic, { qos }]) => this.#subscribe(topic, qos)),
    );
    if (this.#client.connected) this.#report();
  }

  async #subscribe(topic: string, qos: Subscription['qos']): Promise<void> {
    const state = { asked: qos, granted: null as number | null, problem: '' };
    this.#active.set(topic, state);
    const { code, message } = await new Promise<{ code: number | undefined; message: string }>(
      (resolve) => {
        this.#client.subscribe(topic, { qos }, (error, granted, packet) => {
          const answered = packet?.granted[0] as number | undefined;
          resolve({
            code: answered ?? (error ? undefined : granted?.[0]?.qos),
            message: error?.message ?? '',
          });
        });
      },
    );
    if (!this.#client.connected) return;
    if (code !== undefined && code < 128) {
      state.granted = code;
      const less = code < qos ? `, less than the QoS ${qos} that was asked for` : '';
      this.#events.note({ title: `Subscribed to “${topic}” with QoS ${code}${less}` });
      return;
    }
    state.problem = code === undefined ? message : meaningOfReason(code);
    const title = `The broker refused the subscription to “${topic}”. ${state.problem}.`;
    this.#events.note({ title, isError: true });
  }

  #report(): void {
    const states = this.#list.map((subscription): SubscriptionState => {
      const { id, topic } = subscription;
      const problem = problemOf(subscription);
      const active = problem === null ? this.#active.get(topic) : undefined;
      return { id, qos: active?.granted ?? null, problem: problem ?? (active?.problem || null) };
    });
    this.#events.subscriptions(states);
  }
}

const problemOf = ({ topic, problem }: Subscription): string | null =>
  problem ?? filterProblem(topic) ?? null;

function isText(data: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return !data.includes(0);
  } catch {
    return false;
  }
}

/** Properties of a message in plain words. */
function factsOf({ properties }: IPublishPacket): Fact[] {
  if (!properties) return [];
  const { contentType, responseTopic, correlationData, messageExpiryInterval } = properties;
  const facts: Fact[] = [];
  const add = (name: string, value: string | undefined) => {
    if (value !== undefined) facts.push([name.slice(0, MAX_FACT), value.slice(0, MAX_FACT)]);
  };
  add('Content type', contentType);
  add('Response topic', responseTopic);
  if (correlationData) {
    const data = Buffer.from(correlationData);
    add('Correlation data', data.toString(isText(data) ? 'utf8' : 'hex'));
  }
  if (messageExpiryInterval !== undefined) add('Expires after', `${messageExpiryInterval} s`);
  for (const [name, values] of Object.entries(properties.userProperties ?? {})) {
    for (const value of [values].flat()) add(name, value);
  }
  return facts.slice(0, MAX_FACTS);
}

function propertiesFor({
  contentType,
  responseTopic,
  correlationData,
  expirySeconds,
  user,
}: Extract<Parameters<Link['send']>[0], { type: 'mqtt' }>['properties']) {
  const names = new Map<string, string[]>();
  for (const { key, value } of user) names.set(key, [...(names.get(key) ?? []), value]);
  return {
    ...(contentType !== '' && { contentType }),
    ...(responseTopic !== '' && { responseTopic }),
    ...(correlationData !== '' && { correlationData: Buffer.from(correlationData) }),
    ...(expirySeconds > 0 && { messageExpiryInterval: expirySeconds }),
    ...(names.size > 0 && { userProperties: Object.fromEntries(names) }),
  };
}

function describeAnswer(
  { sessionPresent, properties = {} }: IConnackPacket,
  { version }: Settings,
  clientId: string,
): string {
  const lines: [string, unknown][] = [
    ['MQTT', version],
    ['Client ID', clientId],
    ['Session', sessionPresent ? 'continued' : 'new'],
    ['Keep alive set by the broker', properties.serverKeepAlive],
    ['Session expiry in seconds', properties.sessionExpiryInterval],
    ['Highest QoS', properties.maximumQoS],
    ['Largest message in bytes', properties.maximumPacketSize],
    ['Retained messages', properties.retainAvailable],
    ['Wildcards', properties.wildcardSubscriptionAvailable],
    ['Shared subscriptions', properties.sharedSubscriptionAvailable],
    ['Reason', properties.reasonString],
  ];
  const shown = (value: unknown) =>
    value === true ? 'yes' : value === false ? 'no' : String(value);
  return lines
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}: ${shown(value)}`)
    .join('\n');
}

const codeOf = (error: unknown): number | undefined => {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === 'number' ? code : undefined;
};

/** Why the broker did not let us in. */
function describe(error: Error | undefined, { version }: Settings): unknown {
  const other = version === '5.0' ? '3.1.1' : '5.0';
  const code = codeOf(error);
  if (code === undefined) {
    // Such as a broken line, which is explained as for HTTP.
    if (typeof (error as { code?: unknown } | undefined)?.code === 'string') return error;
    return new RefusedError(
      'The broker closed the connection without an answer.',
      [
        'Check the port. Brokers often use 1883 for mqtt:// and 8883 for mqtts://.',
        `Try version ${other} in the Settings tab.`,
        'Check the client ID, user name and password.',
      ],
      { detail: error?.message ?? '' },
    );
  }
  const reason = connectReason(code);
  const hints: Readonly<Record<number, string>> = {
    132: `Choose version ${other} in the Settings tab.`,
    133: 'Change the client ID in the Settings tab.',
    134: 'Check the user name and password in the Auth tab.',
    135: 'Check the user name and password in the Auth tab, and what this user may do.',
    138: 'Ask whoever runs the broker.',
    140: 'Check the user name and password in the Auth tab.',
  };
  return new RefusedError(
    `The broker refused the connection. ${meaningOfReason(reason)}.`,
    [hints[reason] ?? (isPassing(reason) ? 'Try again later.' : 'The broker’s log may say more.')],
    { isFinal: !isPassing(reason), answer: `Reason code: ${code}` },
  );
}

function endingOf({
  isClosing,
  goodbye,
  problem,
}: {
  isClosing: boolean;
  goodbye: IDisconnectPacket | undefined;
  problem: Error | undefined;
}): Ending {
  if (isClosing) return { title: 'Disconnected', details: '', failure: null, isFinal: true };
  if (goodbye) {
    const code = goodbye.reasonCode ?? 0;
    const said = goodbye.properties?.reasonString ?? '';
    const title = `The broker ended the connection. ${meaningOfReason(code)}.`;
    const hints = [
      code === 142
        ? 'Give each client its own ID, or leave the client ID empty in the Settings tab.'
        : 'The broker’s log may say more.',
    ];
    return {
      ...{ title, details: `Reason code: ${code}${said && `\nReason: ${said}`}` },
      failure: { kind: 'network', title, detail: said, hints },
      // Two clients with the same ID would push each other out forever.
      isFinal: code === 142 || !isPassing(code),
    };
  }
  const isSilent = /keepalive/i.test(problem?.message ?? '');
  const title = isSilent ? 'The broker stopped answering.' : 'The connection was lost.';
  const hints = [
    'Check that the broker is still running, and check your network.',
    ...(isSilent
      ? []
      : ['Brokers also end a connection when another client uses the same client ID.']),
  ];
  const detail = problem?.message ?? '';
  return {
    ...{ title, details: detail, isFinal: false },
    failure: { kind: 'network', title, detail, hints },
  };
}
