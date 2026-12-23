import type { TLSSocket } from 'node:tls';
import { WebSocket } from 'ws';
import type { Identity, PeerService } from '../services/peers.ts';
import type { SharedProjects } from '../services/sharedProjects.ts';
import { randomUUID } from 'node:crypto';
import type { ActivityEntry } from '../../shared/activity.ts';
import type { Edit, EditResult } from '../../shared/edits.ts';
import type { Person, Role } from '../../shared/lan.ts';
import { AppError } from '../services/errors.ts';
import { peerFingerprint } from './identity.ts';
import {
  fromHostSchema,
  MAX_FROM_HOST,
  MAX_FROM_PEER,
  PROTOCOL,
  RateLimit,
  readJson,
  type FromHost,
  type FromPeer,
  type Hello,
  type Refusal,
} from './protocol.ts';
import { editToWire, fromWire } from './serialize.ts';

const DIAL_MS = 4_000;
/** The host sends a ping every 10 seconds. */
const SILENCE_MS = 30_000;
/** An answer to a ping after this computer woke up or changed networks. */
const PROBE_MS = 3_000;
const ANSWER_MS = 15_000;

export class RefusedError extends Error {
  readonly reason: Refusal;
  constructor(reason: Refusal, protocol: number) {
    super(refusalText(reason, protocol));
    this.reason = reason;
  }
}

/** The device at this address is not the one we trust. Nothing was sent to it. */
export class WrongDeviceError extends Error {}

/** The system does not let the app reach the local network. */
export const isBlockedBySystem = (error: unknown): boolean =>
  process.platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'EHOSTUNREACH';

function refusalText(reason: Refusal, protocol: number): string {
  switch (reason) {
    case 'version':
      return protocol > PROTOCOL
        ? 'The other device has a newer version of the app. Update yours, then try again.'
        : 'The other device has an older version of the app. Ask them to update it.';
    case 'self':
      return 'This is your own device.';
    case 'certificate_changed':
      return 'The other device trusts a different certificate for you. Ask them to remove you under Network, then pair again.';
    case 'code_invalid':
      return 'This invite code is not known. It may have been withdrawn. Ask for a new one.';
    case 'code_expired':
      return 'This invite code has expired. Codes work for 10 minutes. Ask for a new one.';
    case 'code_used':
      return 'This invite code has been used already. Each code works once. Ask for a new one.';
    case 'declined':
      return 'Your request was declined.';
    case 'busy':
      return 'The other device has too many open requests. Try again in a moment.';
    case 'not_paired':
      return 'The other device no longer shares anything with you.';
    case 'bad_message':
      return 'The other device did not understand this app. Check that you both have the same version.';
  }
}

export interface Dialed {
  socket: WebSocket;
  fingerprint: string;
  address: string;
}

function dial(address: string, identity: Identity, signal: AbortSignal): Promise<Dialed> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://${address}/`, {
      cert: identity.certificate,
      key: identity.privateKey,
      // Self-signed. The caller compares the fingerprint before anything is sent.
      rejectUnauthorized: false,
      minVersion: 'TLSv1.3',
      handshakeTimeout: DIAL_MS,
      maxPayload: MAX_FROM_HOST,
      perMessageDeflate: false,
    });
    const abort = () => socket.terminate();
    signal.addEventListener('abort', abort, { once: true });
    let fingerprint: string | undefined;
    socket.once('upgrade', (response) => {
      fingerprint = peerFingerprint(response.socket as TLSSocket);
    });
    socket.once('open', () => {
      signal.removeEventListener('abort', abort);
      if (fingerprint) resolve({ socket, fingerprint, address });
      else socket.terminate();
    });
    socket.once('close', () => reject(new Error('The connection was closed.')));
    socket.on('error', (error) => {
      reject(error);
      socket.terminate();
    });
  });
}

/**
 * Connects to the first address that answers. With `expected`, only a device with that
 * certificate will do.
 */
export async function dialAny(
  addresses: readonly string[],
  identity: Identity,
  expected: string | null,
  signal: AbortSignal,
): Promise<Dialed> {
  let failure: unknown = new Error('There is no address to connect to.');
  for (const address of addresses) {
    if (signal.aborted) break;
    try {
      const dialed = await dial(address, identity, signal);
      if (expected === null || dialed.fingerprint === expected) return dialed;
      dialed.socket.terminate();
      failure = new WrongDeviceError(address);
    } catch (error) {
      // A wrong device tells more than an address that does not answer.
      if (!(failure instanceof WrongDeviceError)) failure = error;
    }
  }
  throw failure;
}

export function describeDialError(error: unknown, address: string): string {
  if (error instanceof RefusedError) return error.message;
  if (isBlockedBySystem(error)) {
    return 'macOS did not let the app reach the local network. Allow it in System Settings, under Privacy & Security, Local Network.';
  }
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ECONNREFUSED') {
    return `Nothing is listening at ${address}. Check the port, and that LAN sharing is on there.`;
  }
  if (code === 'ENOTFOUND') return `There is no device called ${address}. Check the address.`;
  return `${address} did not answer. Check that you are on the same network, and that a firewall does not block the app there.`;
}

export interface SessionOptions {
  dialed: Dialed;
  identity: Identity;
  join: Hello['join'];
  peers: PeerService;
  projects: SharedProjects;
}

export interface SessionEvents {
  /** The host's user is being asked. */
  onPending: (host: { deviceId: string; name: string }) => void;
  onWelcome: (host: { deviceId: string; name: string }) => void;
  onPresence: () => void;
  /** Projects that are no longer shared with us. */
  onLost: (names: string[]) => void;
  /** What we may do has changed for something we keep following. */
  onRole: (name: string, role: Role) => void;
  onOmitted: (name: string) => void;
  onEnd: (error: Error) => void;
}

interface Question {
  resolve: (answer: never) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Our side of a connection to someone whose projects we follow. */
export class HostSession {
  readonly #options: SessionOptions;
  readonly #events: SessionEvents;
  readonly #presence = new Map<string, Person[]>();
  /** Held back until the user has confirmed the fingerprints and trust is saved. */
  #held: FromHost[] | undefined = [];
  #place = { peerId: '', workspaceId: '' };
  #shared = new Map<string, Role>();
  /** Edits and questions that the host has not answered yet. */
  readonly #questions = new Map<string, Question>();
  #work: Promise<void> = Promise.resolve();
  #silence: ReturnType<typeof setTimeout> | undefined;
  #isEnded = false;

  constructor(options: SessionOptions, events: SessionEvents) {
    this.#options = options;
    this.#events = events;
    const { socket } = options.dialed;
    const { peers, join } = options;
    const limit = new RateLimit(5_000, 500);
    socket.on('message', (data, isBinary) => {
      this.#heard();
      const message = fromHostSchema.safeParse(readJson(data, isBinary));
      if (!limit.take() || !message.success) {
        this.end(new Error('The other device sent something this app does not understand.'));
        return;
      }
      this.#receive(message.data);
    });
    socket.on('ping', () => this.#heard());
    socket.once('close', () => this.end(new Error('The connection was lost.')));
    this.#heard();
    const name = peers.getName() ?? 'Unknown';
    const hello: Hello = {
      ...{ type: 'hello', protocol: PROTOCOL, deviceId: peers.deviceId, name, join },
    };
    socket.send(JSON.stringify(hello));
  }

  get address(): string {
    return this.#options.dialed.address;
  }

  /** Who is online, without ourselves, by project. */
  get presence(): { rootId: string; people: Person[] }[] {
    const { deviceId } = this.#options.peers;
    return [...this.#presence].map(([rootId, people]) => ({
      rootId,
      people: people.filter((person) => person.deviceId !== deviceId),
    }));
  }

  /** What we follow, and what we may do with it. */
  get access(): { rootId: string; role: Role }[] {
    return [...this.#shared].map(([rootId, role]) => ({ rootId, role }));
  }

  /** Asks the host to make a change. Resolves once the result is stored here. */
  edit(rootId: string, edit: Edit): Promise<EditResult> {
    const editId = randomUUID();
    return this.#ask(
      editId,
      { type: 'edit', editId, rootId, edit: editToWire(edit) },
      'The owner’s computer did not answer, so it is not clear whether this was saved. Check it before you try again.',
    );
  }

  activity(rootId: string): Promise<ActivityEntry[]> {
    const askId = randomUUID();
    return this.#ask(
      askId,
      { type: 'activity', askId, rootId },
      'The owner’s computer did not answer. Try again.',
    );
  }

  #ask<T>(id: string, message: FromPeer, silence: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const text = JSON.stringify(message);
      if (Buffer.byteLength(text) > MAX_FROM_PEER) {
        reject(new AppError('not_allowed', 'This is too large to send to its owner.'));
        return;
      }
      const timer = setTimeout(() => {
        this.#questions.delete(id);
        reject(new AppError('not_allowed', silence));
      }, ANSWER_MS);
      this.#questions.set(id, { resolve, reject, timer });
      const { socket } = this.#options.dialed;
      if (socket.readyState === socket.OPEN) socket.send(text);
    });
  }

  #answer(id: string, settle: (question: Question) => void): void {
    const question = this.#questions.get(id);
    if (!question) return;
    this.#questions.delete(id);
    clearTimeout(question.timer);
    settle(question);
  }

  /** Ends the connection soon if it does not work any more. */
  probe(): void {
    const { socket } = this.#options.dialed;
    if (this.#isEnded || socket.readyState !== socket.OPEN) return;
    const timer = setTimeout(() => this.end(new Error('The connection was lost.')), PROBE_MS);
    socket.once('pong', () => clearTimeout(timer));
    socket.once('close', () => clearTimeout(timer));
    socket.ping();
  }

  /** Starts storing what the host shares. Call after trust was saved. */
  follow(peerId: string, workspaceId: string): void {
    this.#place = { peerId, workspaceId };
    const held = this.#held ?? [];
    this.#held = undefined;
    for (const message of held) this.#receive(message);
  }

  send(message: FromPeer): void {
    const { socket } = this.#options.dialed;
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }

  end(error: Error): void {
    if (this.#isEnded) return;
    this.#isEnded = true;
    clearTimeout(this.#silence);
    this.#options.dialed.socket.terminate();
    const lost = new AppError(
      'not_allowed',
      'The connection was lost before the owner answered, so it is not clear whether this was saved. It is checked again when you are connected.',
    );
    for (const id of [...this.#questions.keys()]) this.#answer(id, ({ reject }) => reject(lost));
    this.#events.onEnd(error);
  }

  #heard(): void {
    clearTimeout(this.#silence);
    if (this.#isEnded) return;
    this.#silence = setTimeout(() => this.end(new Error('The connection was lost.')), SILENCE_MS);
  }

  #receive(message: FromHost): void {
    const { projects } = this.#options;
    switch (message.type) {
      case 'refused':
        return this.end(new RefusedError(message.reason, message.protocol));
      case 'pending':
        return this.#events.onPending(message);
      case 'welcome':
        return this.#events.onWelcome(message);
      default:
    }
    if (this.#held) {
      this.#held.push(message);
      return;
    }
    switch (message.type) {
      case 'shares':
        return this.#inOrder(() => this.#setShared(message.roots, message.covered));
      case 'changes': {
        const { rootId, items, removed } = message;
        const { peerId, workspaceId } = this.#place;
        return this.#inOrder(async () => {
          // Sent before the host knew that we left, or something we never asked for.
          if (!this.#shared.has(rootId)) return;
          const received = items.map((item) => fromWire(item, peerId));
          await projects.apply(peerId, workspaceId, rootId, received, removed);
        });
      }
      case 'omitted':
        return this.#events.onOmitted(message.name);
      case 'presence':
        this.#presence.set(message.rootId, message.people);
        return this.#events.onPresence();
      // Both wait until the changes that came before are stored.
      case 'done':
        return this.#inOrder(() =>
          Promise.resolve(
            this.#answer(message.editId, ({ resolve }) => resolve(message.result as never)),
          ),
        );
      case 'rejected':
        return this.#inOrder(() =>
          Promise.resolve(
            this.#answer(message.editId, ({ reject }) =>
              reject(new AppError(message.code, message.message)),
            ),
          ),
        );
      case 'activity':
        return this.#answer(message.askId, ({ resolve }) => resolve(message.entries as never));
    }
  }

  #setShared(
    roots: readonly { id: string; role: Role }[],
    covered: readonly string[],
  ): Promise<void> {
    const { projects } = this.#options;
    const { peerId } = this.#place;
    const nameOf = (id: string) => {
      const [root] = projects.index(id);
      const record = root && projects.read(root).record;
      return record && 'name' in record ? record.name : '';
    };
    const gone = projects.listFrom(peerId).filter((id) => !roots.some((root) => root.id === id));
    const names = gone.flatMap((id) => {
      this.#presence.delete(id);
      const name = nameOf(id);
      projects.removeRoot(peerId, id);
      return covered.includes(id) ? [] : [name];
    });
    // A host must not get at our own projects, or at someone else's, by naming them.
    const theirs = roots.filter(({ id }) => projects.isFrom(peerId, id));
    const before = this.#shared;
    this.#shared = new Map(theirs.map(({ id, role }) => [id, role]));
    for (const { id: rootId, role } of theirs) {
      const previous = before.get(rootId);
      if (previous !== undefined) {
        if (previous !== role) this.#events.onRole(nameOf(rootId), role);
        continue;
      }
      const known = projects
        .index(rootId)
        .map(({ type, id, stamp }): [typeof type, string, string] => [type, id, stamp]);
      // The host sends again what is not listed here.
      this.send({ type: 'subscribe', rootId, known: known.slice(0, 40_000) });
    }
    if (names.length > 0) this.#events.onLost(names);
    this.#events.onPresence();
    return Promise.resolve();
  }

  /** Storing can wait for encryption, and the order of messages matters. */
  #inOrder(work: () => Promise<void>): void {
    this.#work = this.#work
      .then(() => (this.#isEnded ? undefined : work()))
      .catch((error: unknown) => {
        console.error('Could not store what a LAN device sent', error);
        this.end(new Error('The other device sent something that could not be stored.'));
      });
  }
}
