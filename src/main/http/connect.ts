import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { InputError } from './errors.ts';

export interface Proxy {
  host: string;
  port: number;
  /** "username:password" */
  credentials: string | undefined;
}

export interface TlsFiles {
  cert?: Buffer | undefined;
  key?: Buffer | undefined;
  pfx?: Buffer | undefined;
  passphrase?: string | undefined;
}

export interface ConnectTimes {
  start: number;
  dns?: number;
  connected?: number;
  secured?: number;
}

export interface ConnectOptions {
  target: URL;
  proxy: Proxy | undefined;
  /** What to offer inside TLS. HTTP by default. */
  protocols?: string[];
  /** Asks the proxy for a direct line. Always done for TLS. */
  tunnel?: boolean;
  verifyTls: boolean;
  ca: readonly string[];
  client: TlsFiles | undefined;
  signal: AbortSignal;
  times: ConnectTimes;
}

/** URL keeps the brackets around IPv6 addresses, but sockets do not want them. */
export const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, '');
export const portOf = (url: URL) => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);

export const proxyAuthorization = ({ credentials }: Proxy) =>
  credentials === undefined ? undefined : `Basic ${Buffer.from(credentials).toString('base64')}`;

/** Opens the connection for one request, through the proxy if there is one. */
export async function openConnection(options: ConnectOptions): Promise<net.Socket> {
  const { target, proxy, signal, times } = options;
  const isTls = target.protocol === 'https:';
  let socket: net.Socket;
  if (proxy && (isTls || options.tunnel)) {
    socket = await openTunnel(proxy, target, signal, times);
  } else {
    socket = net.connect({
      host: proxy?.host ?? bareHost(target),
      port: proxy?.port ?? portOf(target),
      noDelay: true,
      signal,
    });
    socket.once('lookup', () => (times.dns = performance.now()));
    await once(socket, 'connect', { signal });
  }
  times.connected = performance.now();
  if (!isTls) return socket;

  const secure = startTls(socket, options);
  try {
    await once(secure, 'secureConnect', { signal });
  } catch (error) {
    secure.destroy();
    socket.destroy();
    throw error;
  }
  times.secured = performance.now();
  return secure;
}

async function openTunnel(
  proxy: Proxy,
  target: URL,
  signal: AbortSignal,
  times: ConnectTimes,
): Promise<net.Socket> {
  const authority = `${target.hostname}:${portOf(target)}`;
  const authorization = proxyAuthorization(proxy);
  const request = http.request({
    method: 'CONNECT',
    host: proxy.host,
    port: proxy.port,
    path: authority,
    headers: { Host: authority, ...(authorization && { 'Proxy-Authorization': authorization }) },
    agent: false,
    signal,
  });
  request.once('socket', (s) => s.once('lookup', () => (times.dns = performance.now())));
  request.end();
  // A proxy that ignores CONNECT answers with an ordinary response instead.
  const [response, socket] = await Promise.race([
    once(request, 'connect', { signal }) as Promise<[http.IncomingMessage, net.Socket]>,
    once(request, 'response', { signal }).then(
      ([answer]) => [answer, undefined] as [http.IncomingMessage, undefined],
    ),
  ]);
  if (response.statusCode === 200 && socket) return socket;
  request.destroy();
  throw new InputError(
    response.statusCode === 407 ? 'input' : 'network',
    `The proxy ${proxy.host}:${proxy.port} did not allow the connection (${response.statusCode ?? 0}).`,
    response.statusMessage ?? '',
    [
      response.statusCode === 407
        ? 'Enter the proxy’s user name and password in Settings.'
        : 'Check with whoever runs the proxy, or change the proxy in Settings.',
    ],
  );
}

function startTls(socket: net.Socket, options: ConnectOptions): tls.TLSSocket {
  const { target, verifyTls, ca, client } = options;
  const host = bareHost(target);
  let secureContext: tls.SecureContext;
  try {
    secureContext = client
      ? tls.createSecureContext({ ca: [...ca], ...client })
      : sharedContext(ca);
  } catch (error) {
    socket.destroy();
    if (!client) throw error;
    throw new InputError(
      'tls',
      `The client certificate for ${target.host} could not be used.`,
      (error as Error).message,
      ['Check the certificate files and passphrase in Settings.'],
    );
  }
  return tls.connect({
    socket,
    secureContext,
    // Server names cannot be IP addresses.
    ...(net.isIP(host) ? {} : { servername: host }),
    host,
    rejectUnauthorized: verifyTls,
    ALPNProtocols: options.protocols ?? ['http/1.1'],
  });
}

let cached: { ca: readonly string[]; context: tls.SecureContext } | undefined;

/** Reading over a hundred CA certificates is slow, so do it once per list. */
function sharedContext(ca: readonly string[]): tls.SecureContext {
  if (cached?.ca !== ca) cached = { ca, context: tls.createSecureContext({ ca: [...ca] }) };
  return cached.context;
}
