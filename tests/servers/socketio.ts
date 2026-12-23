import http from 'node:http';
import https from 'node:https';
import { Server } from 'socket.io';
// Version 2 has no types. What is used of it is described below.
// @ts-expect-error -- see above
import ServerV2 from 'socket.io-v2';
import { countUp, TEST_TOKEN } from './websocket.ts';

/** What each server does, for people who start them by hand. */
export const socketioEvents: [name: string, what: string][] = [
  ['echo', 'sends the event back with the same arguments, and acknowledges it'],
  ['silent', 'never acknowledges'],
  ['news', 'comes from the server right after connecting'],
  ['ask', 'makes the server send “question”, which asks for a reply'],
  ['feed', 'with a rate and seconds, such as 1000 and 60, sends that many “tick” events'],
  ['leave', 'makes the server disconnect you'],
  ['/private', `a namespace that needs {"token": "${TEST_TOKEN}"}`],
];

// Both versions have these parts in common.
interface ServerSocket {
  id: string;
  handshake: { auth?: Record<string, unknown>; query: Record<string, string>; headers: object };
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  disconnect(close?: boolean): unknown;
}
type Next = (error?: Error) => void;
interface Namespace {
  use(check: (socket: ServerSocket, next: Next) => void): unknown;
  on(event: 'connection', listener: (socket: ServerSocket) => void): unknown;
}
interface IoServer extends Namespace {
  of(name: string): Namespace;
  close(): unknown;
}

function serve(io: IoServer, version: string): void {
  const welcome = (name: string) => (socket: ServerSocket) => {
    const { auth = {}, query, headers } = socket.handshake;
    socket.emit('news', { version, namespace: name, auth, query, headers });
    socket.on('echo', (...args) => {
      const reply = args.at(-1);
      const sent = typeof reply === 'function' ? args.slice(0, -1) : args;
      socket.emit('echo', ...sent);
      if (typeof reply === 'function') (reply as (...a: unknown[]) => void)('got it', sent.length);
    });
    socket.on('silent', () => undefined);
    socket.on('slow', (reply) => {
      setTimeout(() => (reply as (text: string) => void)('sorry'), 1_300);
    });
    socket.on('ask', () => socket.emit('question', 'Are you there?', () => undefined));
    socket.on('feed', (rate, seconds) => {
      const timer = countUp(Number(rate), Number(seconds), (n) => socket.emit('tick', { n }));
      socket.on('disconnect', () => clearInterval(timer));
    });
    socket.on('leave', () => socket.disconnect(true));
  };
  io.on('connection', welcome('/'));
  io.of('/admin').on('connection', welcome('/admin'));
  const closed = io.of('/private');
  closed.use((socket, next) => {
    const { auth, query } = socket.handshake;
    if ((auth?.['token'] ?? query['token']) === TEST_TOKEN) return next();
    const error = new Error('not allowed');
    next(Object.assign(error, { data: { code: 'NO_TOKEN', hint: 'send a token' } }));
  });
  closed.on('connection', welcome('/private'));
}

const createHttp = (tls?: https.ServerOptions, listener?: http.RequestListener): http.Server =>
  tls ? https.createServer(tls, listener) : http.createServer(listener);

export interface SocketIOServer {
  server: http.Server;
  io: { close(): unknown };
}

/** Servers that are not listening yet. Version 3 of the client uses the server of version 4. */
export function createSocketIOServer(
  version: 'v4' | 'v2',
  { tls, options = {} }: { tls?: https.ServerOptions; options?: object } = {},
): SocketIOServer {
  const server = createHttp(tls);
  const io = (version === 'v4'
    ? new Server(server, options)
    : new (ServerV2 as new (server: http.Server, options: object) => unknown)(
        server,
        options,
      )) as unknown as IoServer;
  serve(io, version);
  return { server, io };
}
