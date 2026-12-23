import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';

export const TEST_TOKEN = 'test-token';

/** What each address does, for people who start the servers by hand. */
export const websocketPaths: [path: string, what: string][] = [
  ['/echo', 'sends back what it gets'],
  ['/headers', 'sends the headers of the handshake as JSON'],
  ['/private', `needs the bearer token “${TEST_TOKEN}”`],
  ['/feed?rate=1000&seconds=60', 'sends that many messages per second'],
  ['/close?code=4001&reason=Bye', 'closes at once with that code'],
  ['/drop?after=2', 'cuts the connection after that many seconds'],
];

/** Chooses one of these if the client offers it. */
const SUBPROTOCOLS = ['chat.v2', 'chat.v1'];

function refuse(socket: Duplex, status: string, body: string): void {
  socket.end(
    `HTTP/1.1 ${status}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nX-Test: refused\r\nConnection: close\r\n\r\n${body}`,
  );
}

/** Calls back this often per second, with the next number each time. */
export function countUp(rate: number, seconds: number, send: (n: number) => void) {
  const startedAt = Date.now();
  let sent = 0;
  const timer = setInterval(() => {
    const due = Math.min(((Date.now() - startedAt) / 1000) * rate, rate * seconds);
    while (sent < due) send(++sent);
    if (sent >= rate * seconds) clearInterval(timer);
  }, 10);
  return timer;
}

function feed(ws: WebSocket, rate: number, seconds: number): void {
  const timer = countUp(rate, seconds, (n) =>
    ws.send(JSON.stringify({ n, price: (n * 7919) % 1000 })),
  );
  ws.on('close', () => clearInterval(timer));
}

/** An HTTP or HTTPS server that is not listening yet. */
export function createWebSocketServer(tls?: https.ServerOptions): http.Server {
  const answer: http.RequestListener = (_request, response) => {
    response.writeHead(426, { 'Content-Type': 'text/plain' }).end('This is a WebSocket server.');
  };
  const server = tls ? https.createServer(tls, answer) : http.createServer(answer);
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (offered) => SUBPROTOCOLS.find((name) => offered.has(name)) ?? false,
  });
  wss.on('headers', (headers) => headers.push('X-Test: welcome', 'Set-Cookie: ws=1'));
  server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
    const numberOf = (name: string, other: number) => Number(searchParams.get(name) ?? other);
    if (pathname === '/private' && request.headers.authorization !== `Bearer ${TEST_TOKEN}`) {
      refuse(socket, '401 Unauthorized', '{"error":"a token is needed"}');
      return;
    }
    if (pathname === '/silent') return;
    if (!/^\/(echo|headers|private|feed|close|drop)$/.test(pathname)) {
      refuse(socket, '404 Not Found', '{"error":"nothing here"}');
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on('error', () => undefined);
      ws.on('message', (data, isBinary) => ws.send(data, { binary: isBinary }));
      if (pathname === '/headers') {
        ws.send(JSON.stringify({ url: request.url, headers: request.headers }));
      }
      if (pathname === '/feed') feed(ws, numberOf('rate', 10), numberOf('seconds', 60));
      if (pathname === '/close') {
        ws.close(numberOf('code', 1000), searchParams.get('reason') ?? '');
      }
      if (pathname === '/drop') setTimeout(() => ws.terminate(), numberOf('after', 2) * 1000);
    });
  });
  return server;
}
