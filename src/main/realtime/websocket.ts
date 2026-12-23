import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { headerValue } from '../../shared/headers.ts';
import type { HeaderList } from '../../shared/records.ts';
import { isFinalClose, meaningOfClose } from '../../shared/realtime/closeCodes.ts';
import { resolveUrl } from '../../shared/url.ts';
import { openConnection } from '../http/connect.ts';
import { baseHeaders, withCookies } from '../http/engine.ts';
import { InputError } from '../http/errors.ts';
import {
  RefusedError,
  writeHeaders,
  type CloseWith,
  type Ending,
  type Link,
  type LinkInput,
} from './adapter.ts';

const MAX_ANSWER = 64_000;
/** How long the server has to answer a goodbye. */
const CLOSE_MS = 3_000;

/** The same address for code that only knows HTTP: TLS, proxies, certificates and cookies. */
export const asHttp = (url: URL): URL => new URL(url.href.replace(/^ws/, 'http'));

/** The handshake needs these to be right, so the app sets them itself. */
const ownHeaders = /^(connection|upgrade|sec-websocket-.*)$/i;

export async function openWebSocket(input: LinkInput): Promise<Link> {
  const { request, events } = input;
  const { connection } = request;
  if (connection.type !== 'websocket') throw new Error('This is not a WebSocket request.');
  const { pingSeconds, maxMessageMb } = connection;
  const { ws, answer } = await openSocket(
    input,
    resolveUrl(request.url, request.pathVariables, 'ws'),
    readSubprotocols(connection.subprotocols),
    // Messages can follow the handshake at once, so nothing may come before listening.
    { maxMessageMb, onOpen: (socket) => follow(socket, pingSeconds, maxMessageMb, events) },
  );
  return {
    details: `${answer.statusCode} ${answer.statusMessage}\n${writeHeaders(headersOf(answer))}`,
    info: ws.protocol === '' ? [] : [['Subprotocol', ws.protocol]],
    send: (message) =>
      new Promise((resolve, reject) => {
        if (message.type !== 'websocket') throw new Error('This is not a WebSocket message.');
        const { data, isBinary } = message;
        ws.send(data, { binary: isBinary }, (error) => (error ? reject(error) : resolve()));
      }),
    close: ({ code = 1000, reason = '' }: CloseWith) => {
      ws.close(code, reason);
      const timer = setTimeout(() => ws.terminate(), CLOSE_MS);
      ws.once('close', () => clearTimeout(timer));
    },
    destroy: () => ws.terminate(),
  };
}

/** Opens a WebSocket with the headers, cookies, certificates and proxy of the request. */
export async function openSocket(
  { request, credentials, network, cookies, signal }: LinkInput,
  url: URL,
  protocols: string[],
  { maxMessageMb = 0, onOpen }: { maxMessageMb?: number; onOpen?: (ws: WebSocket) => void } = {},
): Promise<{ ws: WebSocket; answer: IncomingMessage }> {
  // A handshake has no place for it.
  url.hash = '';
  const headers = baseHeaders(request, credentials, network.userAgent, url);
  const own = headers.find(([name]) => ownHeaders.test(name))?.[0];
  if (own !== undefined) {
    const hasSetting = /protocol$/i.test(own) && request.connection.type === 'websocket';
    throw new InputError('input', `The app sets the header “${own}” itself.`, '', [
      hasSetting
        ? 'Remove it, and enter the subprotocols in the Settings tab.'
        : 'Remove it from the Headers tab.',
    ]);
  }

  const target = asHttp(url);
  const socket = await openConnection({
    ...{ target, tunnel: true, verifyTls: request.settings.verifyTls, signal },
    proxy: await network.proxyFor(target),
    ca: await network.trustedCertificates(),
    client: target.protocol === 'https:' ? await network.clientCertificateFor(target) : undefined,
    times: { start: performance.now() },
  });

  const ws = new WebSocket(url, protocols, {
    headers: asRecord(await withCookies(headers, target, cookies)),
    createConnection: () => socket,
    maxPayload: maxMessageMb * 1_000_000,
  });
  const answer = await handshake(ws, signal, () => onOpen?.(ws)).catch((error: unknown) => {
    // Without a listener, the end of the attempt would count as a crash.
    ws.on('error', () => undefined);
    ws.terminate();
    socket.destroy();
    throw error;
  });
  await cookies.store(target.href, answer.headers['set-cookie'] ?? []);
  return { ws, answer };
}

function readSubprotocols(text: string): string[] {
  const names = text
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const wrong = names.find((name) => !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name));
  if (wrong !== undefined) {
    throw new InputError('input', `“${wrong}” is not a valid subprotocol.`, '', [
      'Subprotocols are names such as “graphql-transport-ws”, separated by commas.',
    ]);
  }
  return [...new Set(names)];
}

/** The same header can be there more than once. */
function asRecord(list: HeaderList): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  const names = new Map<string, string>();
  for (const [name, value] of list) {
    const key = names.get(name.toLowerCase()) ?? name;
    names.set(name.toLowerCase(), key);
    const known = record[key];
    record[key] = known === undefined ? value : [...[known].flat(), value];
  }
  return record;
}

const headersOf = ({ rawHeaders }: IncomingMessage): HeaderList =>
  rawHeaders.flatMap((name, i): HeaderList =>
    i % 2 === 0 ? [[name, rawHeaders[i + 1] ?? '']] : [],
  );

/** Waits until the server has agreed, and returns its answer. */
function handshake(
  ws: WebSocket,
  signal: AbortSignal,
  listen: () => void,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    let answer: IncomingMessage | undefined;
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    const done = () => signal.removeEventListener('abort', stop);
    ws.once('upgrade', (response) => (answer = response));
    ws.once('open', () => {
      done();
      listen();
      if (answer) resolve(answer);
    });
    ws.once('error', (error) => {
      done();
      reject(answer ? wrongAnswer(error, answer) : error);
    });
    ws.once('unexpected-response', (_request, response) => {
      void readRefusal(response).then((error) => {
        done();
        reject(error);
      });
    });
  });
}

const wrongAnswer = (error: Error, answer: IncomingMessage) =>
  new RefusedError(
    'The server’s answer to the WebSocket handshake was not right.',
    [
      /subprotocol/i.test(error.message)
        ? 'Check which subprotocols the server knows. It has to pick one that the client offers.'
        : 'Check that the URL points to a WebSocket endpoint, and that no proxy changes the answer.',
    ],
    {
      isFinal: true,
      detail: error.message,
      answer: `${answer.statusCode} ${answer.statusMessage}\n${writeHeaders(headersOf(answer))}`,
    },
  );

async function readRefusal(response: IncomingMessage): Promise<RefusedError> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_ANSWER) break;
    }
  } catch {
    // What has arrived is still worth showing.
  }
  const body = Buffer.concat(chunks).toString('utf8').slice(0, MAX_ANSWER);
  const { statusCode: status = 0, statusMessage = '' } = response;
  const headers = headersOf(response);
  const name = `${status} ${statusMessage}`.trim();
  return new RefusedError(
    `The server did not open a WebSocket. It answered ${name}.`,
    hintsFor(status, headerValue(headers, 'location')),
    {
      isFinal: [400, 401, 403, 404, 405, 407, 426].includes(status) || status < 400,
      detail: body.replace(/\s+/g, ' ').trim().slice(0, 300),
      answer: `${name}\n${writeHeaders(headers)}${body === '' ? '' : `\n\n${body}`}`,
    },
  );
}

function hintsFor(status: number, location: string | undefined): string[] {
  if (status === 401 || status === 403) {
    return ['Check the auth settings and headers of this request.'];
  }
  if (status >= 300 && status < 400 && location)
    return [`Use the address it points to: ${location}`];
  if (status === 404) return ['Check the path in the URL.'];
  if (status >= 500) return ['Try again later, or check the server’s log.'];
  return ['Check that the URL points to a WebSocket endpoint.'];
}

function follow(
  ws: WebSocket,
  pingSeconds: number,
  maxMessageMb: number,
  events: LinkInput['events'],
): void {
  let problem: Error | undefined;
  let isSilent = false;
  let isWaiting = false;
  ws.on('error', (error) => (problem = error));
  ws.on('message', (data, isBinary) => {
    isWaiting = false;
    events.received(asBuffer(data), isBinary);
  });
  ws.on('pong', () => (isWaiting = false));
  const ping = () => {
    if (isWaiting) {
      isSilent = true;
      ws.terminate();
      return;
    }
    isWaiting = true;
    ws.ping();
  };
  const timer = pingSeconds > 0 ? setInterval(ping, pingSeconds * 1000) : undefined;
  ws.once('close', (code, reason) => {
    clearInterval(timer);
    const isTooLarge = (problem as { code?: string } | undefined)?.code?.includes('MESSAGE_LENGTH');
    events.ended(
      isTooLarge
        ? tooLarge(maxMessageMb)
        : isSilent
          ? noAnswer(pingSeconds)
          : closed(code, reason.toString(), problem),
    );
  });
}

const asBuffer = (data: WebSocket.RawData): Buffer =>
  Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);

function closed(code: number, reason: string, problem: Error | undefined): Ending {
  const meaning = meaningOfClose(code);
  const details = [
    `Code: ${code}`,
    `Meaning: ${meaning}`,
    `Reason: ${reason || 'none given'}`,
    ...(problem ? [`Problem: ${problem.message}`] : []),
  ].join('\n');
  const isLost = code === 1006;
  const title = isLost
    ? 'The connection was lost.'
    : `Closed with code ${code}${reason ? `: ${reason}` : ''}`;
  const isNormal = [1000, 1001, 1005].includes(code) || (code >= 3000 && !isFinalClose(code));
  return {
    title,
    details,
    failure: isNormal
      ? null
      : {
          kind: 'network',
          title: isLost ? title : `The connection was closed with code ${code}. ${meaning}.`,
          detail: reason || (problem?.message ?? ''),
          hints: isLost
            ? ['Check that the server is still running, and check your network.']
            : ['The server’s log may say more.'],
        },
    isFinal: isFinalClose(code),
  };
}

function tooLarge(maxMessageMb: number): Ending {
  const title = `The server sent a message larger than ${maxMessageMb} MB.`;
  const hints = ['Raise the largest message size in the Settings tab.'];
  return {
    ...{ title, details: 'The connection was closed with code 1009.', isFinal: true },
    failure: { kind: 'network', title, detail: '', hints },
  };
}

function noAnswer(pingSeconds: number): Ending {
  const title = 'The server stopped answering.';
  const detail = `It did not answer a ping within ${pingSeconds} seconds.`;
  const hints = ['Check that the server is still running, and check your network.'];
  return {
    ...{ title, details: detail, isFinal: false },
    failure: { kind: 'network', title, detail, hints },
  };
}
