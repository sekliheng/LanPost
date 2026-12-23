import type { TLSSocket } from 'node:tls';
import { onTestFinished, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startBonjour, type StartDiscovery } from '../../src/main/lan/discovery.ts';
import { createIdentity, fingerprintOf, peerFingerprint } from '../../src/main/lan/identity.ts';
import { PROTOCOL } from '../../src/main/lan/protocol.ts';
import { LanService } from '../../src/main/lan/service.ts';
import { createServices } from '../../src/main/services/index.ts';
import type { Identity } from '../../src/main/services/peers.ts';
import type { FirewallStatus, Role } from '../../src/shared/lan.ts';
import type { AppEvent } from '../../src/shared/ipc.ts';
import { fakeEncryptor, temporaryDatabase } from './helpers.ts';

export const until = <T>(check: () => T, timeout = 5_000) =>
  vi.waitFor(
    () => {
      const value = check();
      if (!value) throw new Error(`Still not true: ${check.toString()}`);
      return value;
    },
    { timeout, interval: 5 },
  );

const noDiscovery: StartDiscovery = () => ({ stop: () => Promise.resolve() });

// Test files run at the same time. Each needs ports of its own, or users would meet strangers.
let nextPort = 21_000 + Number(process.env.VITEST_WORKER_ID ?? 0) * 1_000;

interface StartOptions {
  finds?: boolean;
  checkFirewall?: () => Promise<FirewallStatus>;
}

/** One person's app without its window. */
export async function startUser(name: string, { finds = false, checkFirewall }: StartOptions = {}) {
  const db = temporaryDatabase();
  const services = createServices(db, fakeEncryptor);
  const events: AppEvent[] = [];
  services.events.subscribe((event) => events.push(event));
  const open = () =>
    new LanService(services, {
      bindAddress: '127.0.0.1',
      addresses: () => ['127.0.0.1'],
      ...(checkFirewall && { checkFirewall }),
      startDiscovery: finds ? startBonjour(() => ['127.0.0.1']) : noDiscovery,
    });
  let lan = open();
  lan.setName(name);
  const port = (nextPort += 10);
  services.settings.update({ lanEnabled: true, lanPort: port });
  await lan.start();
  onTestFinished(() => lan.stop());
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  return {
    name,
    db,
    services,
    port,
    workspaceId,
    me: services.localActor,
    get lan() {
      return lan;
    },
    get state() {
      return lan.getState();
    },
    notices: () => events.flatMap((e) => (e.type === 'notice' ? [e.message] : [])),
    stop: () => lan.stop(),
    restart: async () => {
      await lan.stop();
      lan = open();
      await lan.start();
    },
  };
}
export type User = Awaited<ReturnType<typeof startUser>>;

export const createProject = ({ services, workspaceId, me }: User, name = 'Shop') =>
  services.library.createProject(workspaceId, name, me);

/** Joins with an invite code and waits until the project has arrived. */
export async function join(
  owner: User,
  guest: User,
  rootId: string,
  role: Role = 'viewer',
): Promise<void> {
  guest.lan.joinWithCode(owner.lan.invite(rootId, role).code, guest.workspaceId);
  await until(() => {
    const { projects, documents } = guest.services.library.getAll();
    return [...projects, ...documents].some((root) => root.id === rootId);
  });
}

/** Talks to a host without any of the app's own checks. */
export async function rawPeer(
  port: number,
  identity?: Identity,
): Promise<{
  socket: WebSocket;
  fingerprint: string;
  hostFingerprint: string | undefined;
  received: { type: string; [key: string]: unknown }[];
  text: () => string;
  isClosed: () => boolean;
  send: (message: unknown) => void;
  hello: (deviceId: string, join: object, protocol?: number) => void;
  next: (type: string) => Promise<{ type: string; [key: string]: unknown }>;
}> {
  const own = identity ?? (await createIdentity());
  const received: { type: string; [key: string]: unknown }[] = [];
  let hostFingerprint: string | undefined;
  let isClosed = false;
  const socket = new WebSocket(`wss://127.0.0.1:${port}`, {
    cert: own.certificate,
    key: own.privateKey,
    rejectUnauthorized: false,
  });
  socket.on('message', (data: Buffer) => received.push(JSON.parse(data.toString())));
  socket.on('error', () => undefined);
  socket.on('close', () => (isClosed = true));
  socket.on('upgrade', (response) => {
    hostFingerprint = peerFingerprint(response.socket as TLSSocket);
  });
  await new Promise((resolve) => socket.once('open', resolve));
  onTestFinished(() => socket.terminate());
  const send = (message: unknown) => socket.send(JSON.stringify(message));
  return {
    socket,
    fingerprint: fingerprintOf(own),
    hostFingerprint,
    received,
    text: () => JSON.stringify(received),
    isClosed: () => isClosed,
    send,
    hello: (deviceId, how, protocol = PROTOCOL) =>
      send({ type: 'hello', protocol, deviceId, name: 'Raw', join: how }),
    next: (type) =>
      until(() => received.find((message) => message.type === type) as (typeof received)[number]),
  };
}
