import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import { webcrypto } from 'node:crypto';
import 'reflect-metadata';
import * as x509 from '@peculiar/x509';
import { onTestFinished } from 'vitest';

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void;

/** Starts a server on a free port, stops it when the test ends, and returns the port. */
export async function listen(server: net.Server): Promise<number> {
  const sockets = new Set<net.Socket>();
  server.on('connection', (socket: net.Socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return (server.address() as AddressInfo).port;
}

export const startHttp = async (handler: Handler) =>
  `http://127.0.0.1:${await listen(http.createServer(handler))}`;

export const startHttps = async (options: https.ServerOptions, handler: Handler) =>
  `https://localhost:${await listen(https.createServer(options, handler))}`;

export async function readAll(request: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** A proxy that tunnels CONNECT and forwards plain requests, and lists what it saw. */
export async function startProxy(credentials?: string) {
  const seen: string[] = [];
  const isAllowed = (request: http.IncomingMessage) =>
    credentials === undefined ||
    request.headers['proxy-authorization'] ===
      `Basic ${Buffer.from(credentials).toString('base64')}`;
  const server = http.createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    if (!isAllowed(request)) {
      response.writeHead(407).end();
      return;
    }
    const forwarded = http.request(
      request.url ?? '',
      { method: request.method, headers: request.headers },
      (answer) => {
        response.writeHead(answer.statusCode ?? 500, answer.headers);
        answer.pipe(response);
      },
    );
    request.pipe(forwarded);
  });
  server.on('connect', (request: http.IncomingMessage, socket: net.Socket) => {
    seen.push(`CONNECT ${request.url}`);
    if (!isAllowed(request)) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
      return;
    }
    const target = net.connect(Number(request.url?.split(':')[1]), '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 OK\r\n\r\n');
      target.pipe(socket).pipe(target);
    });
    target.on('error', () => socket.destroy());
    socket.on('close', () => target.destroy());
  });
  return { port: await listen(server), seen };
}

const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
const day = 24 * 60 * 60 * 1000;

interface Certificate {
  cert: string;
  key: string;
  issuer: { name: string; keys: webcrypto.CryptoKeyPair };
}

export async function makeCertificate(options: {
  name: string;
  issuer?: Certificate;
  host?: string;
  expired?: boolean;
}): Promise<Certificate> {
  const { name, issuer, host = 'localhost', expired = false } = options;
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const now = Date.now();
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber: Buffer.from(webcrypto.getRandomValues(new Uint8Array(8))).toString('hex'),
    subject: `CN=${name}`,
    issuer: issuer?.issuer.name ?? `CN=${name}`,
    notBefore: new Date(now - 10 * day),
    notAfter: new Date(expired ? now - day : now + 10 * day),
    signingAlgorithm: algorithm,
    publicKey: keys.publicKey,
    signingKey: issuer?.issuer.keys.privateKey ?? keys.privateKey,
    extensions: issuer
      ? [new x509.SubjectAlternativeNameExtension([{ type: 'dns', value: host }])]
      : [new x509.BasicConstraintsExtension(true, undefined, true)],
  });
  const key = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey));
  return {
    cert: certificate.toString('pem'),
    key: `-----BEGIN PRIVATE KEY-----\n${key.toString('base64')}\n-----END PRIVATE KEY-----\n`,
    issuer: { name: `CN=${name}`, keys },
  };
}
