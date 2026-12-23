import net from 'node:net';
import http from 'node:http';
import tls from 'node:tls';
import { Aedes } from 'aedes';
import { createWebSocketStream, WebSocketServer } from 'ws';
import { countUp, TEST_TOKEN } from './websocket.ts';

/** What the broker does, for people who start it by hand. */
export const mqttTopics: [topic: string, what: string][] = [
  ['clock', 'gets the time every second'],
  ['feed', 'with {"rate": 1000, "seconds": 60} sends that many messages to feed/data'],
  ['closed/#', 'cannot be subscribed or published to'],
];
export const mqttLogin = `Any name works without a password. The user “ann” needs “${TEST_TOKEN}”.`;

export interface MqttBroker {
  broker: Aedes;
  server: net.Server;
  /** The same broker over WebSocket. */
  web: http.Server;
  close(): Promise<void>;
}

type Options = NonNullable<ConstructorParameters<typeof Aedes>[0]>;

/** A broker that is not listening yet. */
export async function createMqttBroker({
  tls: files,
  hasClock = false,
  ...options
}: Options & { tls?: tls.TlsOptions; hasClock?: boolean } = {}): Promise<MqttBroker> {
  const broker = await Aedes.createBroker({
    authenticate: (_client, username, password, done) => {
      const isRight = username !== 'ann' || password?.toString() === TEST_TOKEN;
      if (isRight) return done(null, true);
      // 4: wrong user name or password
      done(Object.assign(new Error('wrong password'), { returnCode: 4 as never }), null);
    },
    authorizePublish: (_client, { topic }, done) =>
      done(topic.startsWith('closed/') ? new Error('not allowed') : null),
    authorizeSubscribe: (_client, subscription, done) =>
      done(null, subscription.topic.startsWith('closed/') ? null : subscription),
    ...options,
  });
  const handle = (socket: net.Socket) => void broker.handle(socket);
  const server = files ? tls.createServer(files, handle) : net.createServer(handle);
  const web = http.createServer();
  const sockets = new WebSocketServer({
    server: web,
    handleProtocols: (offered) => (offered.has('mqtt') ? 'mqtt' : false),
  });
  sockets.on('connection', (ws, request) => broker.handle(createWebSocketStream(ws), request));
  const publish = (topic: string, payload: string) =>
    broker.publish(
      { ...{ cmd: 'publish', topic, payload }, ...{ qos: 0, retain: false, dup: false } },
      () => undefined,
    );
  const clock = hasClock
    ? setInterval(() => publish('clock', new Date().toISOString()), 1000)
    : undefined;
  let feed: ReturnType<typeof countUp> | undefined;
  broker.on('publish', ({ topic, payload }) => {
    if (topic !== 'feed') return;
    const { rate, seconds } = JSON.parse(payload.toString()) as { rate: number; seconds: number };
    clearInterval(feed);
    feed = countUp(rate, seconds, (n) => publish('feed/data', `{"n":${n}}`));
  });
  return {
    ...{ broker, server, web },
    close: async () => {
      clearInterval(clock);
      clearInterval(feed);
      await new Promise<void>((resolve) => broker.close(() => resolve()));
      server.close();
      sockets.close();
      web.close();
      web.closeAllConnections();
    },
  };
}
