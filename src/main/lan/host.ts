import { createHash, randomUUID } from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Invite, Person, Role, Viewing } from '../../shared/lan.ts';
import type { RecordRef } from '../../shared/records.ts';
import type { ActivityService } from '../services/activity.ts';
import type { EditService } from '../services/edits.ts';
import { AppError } from '../services/errors.ts';
import type { Identity, Offer, PeerService, Share } from '../services/peers.ts';
import type { SharedProjects } from '../services/sharedProjects.ts';
import { peerFingerprint } from './identity.ts';
import { encodeInvite, newToken } from './inviteCode.ts';
import {
  fromPeerSchema,
  greetingSchema,
  helloSchema,
  MAX_FROM_PEER,
  MAX_ITEM,
  PROTOCOL,
  RateLimit,
  readJson,
  type FromHost,
  type FromPeer,
  type Hello,
  type Refusal,
} from './protocol.ts';
import { editFromWire, toWire } from './serialize.ts';

export const INVITE_MS = 10 * 60 * 1000;
const HELLO_MS = 10_000;
const HEARTBEAT_MS = 10_000;
const MAX_CONNECTIONS = 100;
const MAX_REQUESTS = 5;
/** Edits from one person that are still to be applied. */
const MAX_WAITING = 200;
/** Items are grouped up to about this size, so that a large project arrives in steps. */
const BATCH_BYTES = 512 * 1024;

export interface JoinRequest {
  id: string;
  name: string;
  address: string;
  fingerprint: string;
}

interface Sent {
  type: RecordRef['type'];
  stamp: string;
  /** Too large, so they do not have it, nor anything inside it. */
  isOmitted?: boolean;
}

interface Member {
  id: string;
  socket: WebSocket;
  /** What this person has, for each project they follow. */
  sent: Map<string, Map<string, Sent>>;
  /** The shares they were last told about. */
  shares: string;
  viewing: Viewing | null;
  /** Edits are applied one after the other, in the order they arrived. */
  work: Promise<void>;
  waiting: number;
}

interface Waiting extends JoinRequest {
  socket: WebSocket;
  accept: (roots: readonly Offer[]) => void;
}

export interface HostOptions {
  identity: Identity;
  fingerprint: string;
  peers: PeerService;
  projects: SharedProjects;
  edits: EditService;
  activity: ActivityService;
  bindAddress: string;
  addresses: () => string[];
  /** Something shown to the user has changed. */
  onChange: () => void;
  notify: (message: string) => void;
}

/** Lets people who were accepted follow our shared projects. Decides what each of them may do. */
export class LanHost {
  readonly #options: HostOptions;
  readonly #server: https.Server;
  readonly #sockets: WebSocketServer;
  readonly #members = new Map<string, Member>();
  readonly #waiting = new Map<string, Waiting>();
  readonly #invites = new Map<
    string,
    { rootId: string; role: Role; expiresAt: number; isUsed: boolean }
  >();
  #viewing: Viewing | null = null;
  #heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(options: HostOptions) {
    this.#options = options;
    const { certificate, privateKey } = options.identity;
    this.#server = https.createServer(
      {
        cert: certificate,
        key: privateKey,
        minVersion: 'TLSv1.3',
        requestCert: true,
        // Certificates are self-signed. They are checked against the ones we trust instead.
        rejectUnauthorized: false,
        handshakeTimeout: HELLO_MS,
      },
      (_request, response) => response.writeHead(404).end(),
    );
    this.#server.maxConnections = MAX_CONNECTIONS;
    this.#sockets = new WebSocketServer({
      server: this.#server,
      maxPayload: MAX_FROM_PEER,
      perMessageDeflate: false,
    });
    this.#sockets.on('connection', (socket, request) => {
      this.#greet(socket, request.socket as TLSSocket);
    });
  }

  /** Uses the next free port if this one is taken. Returns the port. */
  async start(port: number): Promise<number> {
    const listen = (next: number) =>
      new Promise<void>((resolve, reject) => {
        // The WebSocket server passes on errors of the server it uses.
        const fail = (error: Error) => reject(error);
        this.#sockets.once('error', fail);
        this.#server.listen(next, this.#options.bindAddress, () => {
          this.#sockets.off('error', fail);
          resolve();
        });
      });
    for (let offset = 0; ; offset++) {
      try {
        await listen(port + offset);
        break;
      } catch (error) {
        const isTaken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
        if (!isTaken || offset >= 9 || port + offset >= 65_535) throw error;
      }
    }
    this.#sockets.on('error', (error) => console.error('LAN server', error));
    this.#heartbeat = setInterval(() => this.#checkConnections(), HEARTBEAT_MS);
    return (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    clearInterval(this.#heartbeat);
    for (const socket of this.#sockets.clients) socket.terminate();
    this.#members.clear();
    this.#waiting.clear();
    this.#invites.clear();
    this.#sockets.close();
    this.#server.closeAllConnections();
    if (this.#server.listening) {
      await new Promise((resolve) => this.#server.close(resolve));
    }
  }

  get requests(): JoinRequest[] {
    return [...this.#waiting.values()].map(({ id, name, address, fingerprint }) => ({
      ...{ id, name, address, fingerprint },
    }));
  }

  isOnline(peerId: string): boolean {
    return this.#members.has(peerId);
  }

  /** The people following one of our projects, without ourselves. */
  peopleIn(rootId: string): Person[] {
    const allowed = new Set(
      this.#options.peers
        .listShares()
        .filter((s) => s.rootId === rootId)
        .map((s) => s.peerId),
    );
    return [...this.#members.values()]
      .filter(({ id }) => allowed.has(id))
      .map(({ id, viewing }) => ({
        deviceId: id,
        name: this.#options.peers.get(id)?.name ?? 'Unknown',
        ...openIn(viewing, rootId),
      }));
  }

  /** A code for one project that lets one person in without asking us. */
  invite(rootId: string, role: Role, port: number): Invite {
    const { peers, fingerprint, addresses } = this.#options;
    peers.offer(rootId, role);
    const token = newToken();
    const expiresAt = Date.now() + INVITE_MS;
    // Old ones are kept for a while, to say why a code no longer works.
    for (const [key, invite] of this.#invites) {
      if (invite.expiresAt < Date.now() - 6 * INVITE_MS) this.#invites.delete(key);
    }
    this.#invites.set(hash(token), { rootId, role, expiresAt, isUsed: false });
    return { code: encodeInvite({ addresses: addresses(), port, fingerprint, token }), expiresAt };
  }

  answer(requestId: string, roots: readonly Offer[] | null): void {
    const waiting = this.#waiting.get(requestId);
    if (!waiting) return;
    this.#waiting.delete(requestId);
    if (roots) waiting.accept(roots);
    else this.#refuse(waiting.socket, 'declined');
    this.#options.onChange();
  }

  /** Call after shares changed. Takes effect at once. */
  sharesChanged(): void {
    const { peers } = this.#options;
    const offered = new Set(peers.listOffers().map((offer) => offer.rootId));
    for (const [key, { rootId }] of this.#invites) {
      if (!offered.has(rootId)) this.#invites.delete(key);
    }
    for (const member of [...this.#members.values()]) {
      if (peers.get(member.id)) this.#tellShares(member);
      else {
        this.#members.delete(member.id);
        this.#refuse(member.socket, 'not_paired');
      }
    }
    this.#tellPresence();
    this.#options.onChange();
  }

  /** Call after records changed. Sends everyone what is new to them. */
  recordsChanged(): void {
    const index = this.#cachedIndex();
    for (const member of this.#members.values()) {
      this.#tellShares(member);
      for (const rootId of member.sent.keys()) this.#sync(member, rootId, index);
    }
  }

  setViewing(viewing: Viewing | null): void {
    this.#viewing = viewing;
    this.#tellPresence();
  }

  /** Our name is part of what others see. */
  tellPresence(): void {
    this.#tellPresence();
  }

  #greet(socket: WebSocket, tls: TLSSocket): void {
    const fingerprint = peerFingerprint(tls);
    const address = tls.remoteAddress?.replace(/^::ffff:/, '') ?? 'unknown';
    socket.on('error', () => socket.terminate());
    if (!fingerprint) return this.#refuse(socket, 'bad_message');
    const timer = setTimeout(() => socket.terminate(), HELLO_MS);
    socket.once('close', () => clearTimeout(timer));
    socket.once('message', (data, isBinary) => {
      clearTimeout(timer);
      const message = readJson(data, isBinary);
      const greeting = greetingSchema.safeParse(message);
      if (!greeting.success) return this.#refuse(socket, 'bad_message');
      if (greeting.data.protocol !== PROTOCOL) return this.#refuse(socket, 'version');
      const hello = helloSchema.safeParse(message);
      if (!hello.success) return this.#refuse(socket, 'bad_message');
      this.#guard(socket, () => this.#identify(socket, hello.data, fingerprint, address));
    });
  }

  #identify(socket: WebSocket, hello: Hello, fingerprint: string, address: string): void {
    const { peers, notify } = this.#options;
    const { deviceId, name, join } = hello;
    if (deviceId === peers.deviceId) return this.#refuse(socket, 'self');
    const known = peers.identify(deviceId, fingerprint);
    if (known === 'changed') {
      const trusted = peers.get(deviceId)?.name ?? name;
      notify(
        `Blocked a device that says it is “${trusted}”, because its certificate is not the one you trust. If ${trusted} reset their identity, remove them in Network and pair again.`,
      );
      return this.#refuse(socket, 'certificate_changed');
    }
    if (join.how === 'member') {
      if (!known) return this.#refuse(socket, 'not_paired');
      peers.seen(deviceId, name);
      return this.#admit(socket, deviceId);
    }
    if (join.how === 'code') {
      const invite = this.#invites.get(hash(join.token));
      if (!invite || !peers.listOffers().some((offer) => offer.rootId === invite.rootId)) {
        return this.#refuse(socket, 'code_invalid');
      }
      if (invite.isUsed) return this.#refuse(socket, 'code_used');
      if (invite.expiresAt < Date.now()) return this.#refuse(socket, 'code_expired');
      invite.isUsed = true;
      peers.trust({ id: deviceId, name, fingerprint });
      peers.share(invite.rootId, deviceId, invite.role);
      const [root] = this.#options.projects.index(invite.rootId);
      const shared = root ? nameOf(this.#options.projects.read(root)) : '';
      notify(`${name} joined “${shared}” with your invite code.`);
      return this.#admit(socket, deviceId);
    }
    this.#ask(socket, { deviceId, name, fingerprint, address });
  }

  /** A fault while handling one person's message must not stop the app. */
  #guard(socket: WebSocket, work: () => void): void {
    try {
      work();
    } catch (error) {
      console.error('LAN message failed', error);
      socket.terminate();
    }
  }

  #ask(
    socket: WebSocket,
    { deviceId, name, fingerprint, address }: Omit<JoinRequest, 'id'> & { deviceId: string },
  ): void {
    const { peers, onChange } = this.#options;
    // Someone who asks again replaces their earlier question.
    for (const [id, other] of this.#waiting) {
      if (other.fingerprint !== fingerprint) continue;
      this.#waiting.delete(id);
      other.socket.terminate();
    }
    if (this.#waiting.size >= MAX_REQUESTS) return this.#refuse(socket, 'busy');
    const id = randomUUID();
    const accept = (roots: readonly Offer[]) => {
      peers.trust({ id: deviceId, name, fingerprint });
      const offered = new Set(peers.listOffers().map((offer) => offer.rootId));
      for (const { rootId, role } of roots) {
        if (offered.has(rootId)) peers.share(rootId, deviceId, role);
      }
      this.#admit(socket, deviceId);
    };
    this.#waiting.set(id, { id, name, address, fingerprint, socket, accept });
    socket.once('close', () => {
      if (this.#waiting.delete(id)) onChange();
    });
    this.#send(socket, { type: 'pending', ...this.#self() });
    onChange();
  }

  #admit(socket: WebSocket, peerId: string): void {
    this.#members.get(peerId)?.socket.terminate();
    const member: Member = {
      ...{ id: peerId, socket, sent: new Map(), shares: '', viewing: null },
      ...{ work: Promise.resolve(), waiting: 0 },
    };
    this.#members.set(peerId, member);
    const limit = new RateLimit(200, 20);
    socket.on('message', (data, isBinary) => {
      if (this.#members.get(peerId) !== member) return;
      const message = fromPeerSchema.safeParse(readJson(data, isBinary));
      if (!limit.take() || !message.success) {
        this.#members.delete(peerId);
        this.#refuse(socket, 'bad_message');
        this.#membersChanged();
        return;
      }
      this.#guard(socket, () => this.#receive(member, message.data));
    });
    socket.once('close', () => {
      if (this.#members.get(peerId) !== member) return;
      this.#members.delete(peerId);
      this.#options.peers.seen(peerId);
      this.#membersChanged();
    });
    this.#send(socket, { type: 'welcome', ...this.#self() });
    this.#tellShares(member);
    this.#membersChanged();
  }

  #receive(member: Member, message: FromPeer): void {
    const share = 'rootId' in message ? this.#shareOf(member, message.rootId) : undefined;
    switch (message.type) {
      case 'subscribe': {
        if (!share) return;
        const known = message.known.map(([type, id, stamp]) => [id, { type, stamp }] as const);
        member.sent.set(message.rootId, new Map(known));
        this.#sync(member, message.rootId, this.#cachedIndex());
        this.#tellPresence();
        return;
      }
      case 'viewing': {
        const { item } = message;
        member.viewing = item && this.#shareOf(member, item.rootId) ? item : null;
        this.#membersChanged();
        return;
      }
      case 'leave':
        this.#options.peers.unshare(message.rootId, member.id);
        this.sharesChanged();
        return;
      case 'activity': {
        const entries = share
          ? this.#options.activity.list(message.rootId, share.since, (id) => this.#personName(id))
          : [];
        this.#send(member.socket, { type: 'activity', askId: message.askId, entries });
        return;
      }
      case 'edit':
        if (member.waiting >= MAX_WAITING) throw new Error('Too many edits at once');
        member.waiting += 1;
        member.work = member.work
          .then(() => this.#edit(member, message))
          .catch((error: unknown) => {
            console.error('A LAN edit failed', error);
            member.socket.terminate();
          })
          .finally(() => (member.waiting -= 1));
    }
  }

  /** Makes a change that someone asked for, if they may. The answer always tells how it went. */
  async #edit(
    member: Member,
    { editId, rootId, edit }: Extract<FromPeer, { type: 'edit' }>,
  ): Promise<void> {
    const { edits, projects, peers } = this.#options;
    try {
      // The role is checked here, whatever the other app allows its user to do. It is read again
      // for each edit, because it can change while others are waiting.
      const share = this.#members.get(member.id) === member && this.#shareOf(member, rootId);
      if (!share) throw new AppError('not_allowed', 'This is not shared with you.');
      if (share.role !== 'editor') {
        throw new AppError('not_allowed', 'You can view this, but not change it.');
      }
      const own = editFromWire(edit, {
        ...{ senderId: member.id, ownId: peers.deviceId },
        privateIds: () => projects.privateIds(rootId),
      });
      const result = await edits.apply(own, { deviceId: member.id }, rootId);
      // First what changed, so that they have it when they hear that it worked.
      this.recordsChanged();
      this.#send(member.socket, { type: 'done', editId, result });
    } catch (error) {
      const isExpected = error instanceof AppError;
      if (!isExpected) console.error('A LAN edit failed', error);
      this.recordsChanged();
      this.#send(member.socket, {
        ...{ type: 'rejected', editId, code: isExpected ? error.code : 'internal' },
        message: isExpected ? error.message : 'The owner’s app could not make this change.',
      });
    }
  }

  #shareOf(member: Member, rootId: string): Share | undefined {
    return this.#options.peers.sharesOf(member.id).roots.find((share) => share.rootId === rootId);
  }

  #personName(deviceId: string): string | null {
    const self = this.#self();
    return deviceId === self.deviceId
      ? self.name
      : (this.#options.peers.get(deviceId)?.name ?? null);
  }

  #tellShares(member: Member): void {
    const shares = this.#options.peers.sharesOf(member.id);
    const roots = shares.roots.map(({ rootId, type, role }) => ({ id: rootId, type, role }));
    const text = JSON.stringify([roots, shares.covered]);
    if (text === member.shares) return;
    member.shares = text;
    for (const rootId of member.sent.keys()) {
      if (!roots.some(({ id }) => id === rootId)) member.sent.delete(rootId);
    }
    if (!roots.some(({ id }) => id === member.viewing?.rootId)) member.viewing = null;
    this.#send(member.socket, { type: 'shares', roots, covered: shares.covered });
  }

  /** Several people often follow the same project. */
  #cachedIndex() {
    const cache = new Map<string, ReturnType<SharedProjects['index']>>();
    return (rootId: string) => {
      const entries = cache.get(rootId) ?? this.#options.projects.index(rootId);
      cache.set(rootId, entries);
      return entries;
    };
  }

  /** Compares what someone has with what there is, and sends the difference. */
  #sync(
    member: Member,
    rootId: string,
    index: (rootId: string) => ReturnType<SharedProjects['index']>,
  ): void {
    const sent = member.sent.get(rootId);
    if (!sent) return;
    const entries = index(rootId);
    let items: string[] = [];
    let bytes = 0;
    const flush = (removed: RecordRef[] = []) => {
      if (items.length === 0 && removed.length === 0) return;
      // The items are text already, so that large ones are not converted twice.
      const head = JSON.stringify({ type: 'changes', rootId, removed }).slice(0, -1);
      member.socket.send(`${head},"items":[${items.join(',')}]}`);
      items = [];
      bytes = 0;
    };
    for (const { type, id, stamp } of entries) {
      if (sent.get(id)?.stamp === stamp) continue;
      const item = toWire(this.#options.projects.read({ type, id }, rootId));
      if (item.type === 'example' && sent.get(item.record.requestId)?.isOmitted) continue;
      const text = JSON.stringify(item);
      sent.set(id, { type, stamp });
      if (Buffer.byteLength(text) > MAX_ITEM) {
        sent.set(id, { type, stamp, isOmitted: true });
        this.#send(member.socket, { type: 'omitted', name: nameOf(item) });
        continue;
      }
      if (bytes > 0 && bytes + text.length > BATCH_BYTES) flush();
      items.push(text);
      bytes += text.length;
    }
    const current = new Set(entries.map((entry) => entry.id));
    const removed: RecordRef[] = [];
    for (const [id, { type }] of sent) {
      if (current.has(id)) continue;
      sent.delete(id);
      removed.push({ type, id });
    }
    flush(removed);
  }

  #membersChanged(): void {
    this.#tellPresence();
    this.#options.onChange();
  }

  #tellPresence(): void {
    const { deviceId, name } = this.#self();
    const people = new Map<string, Person[]>();
    for (const member of this.#members.values()) {
      for (const rootId of member.sent.keys()) {
        const list = people.get(rootId) ?? [
          { deviceId, name, ...openIn(this.#viewing, rootId) },
          ...this.peopleIn(rootId),
        ];
        people.set(rootId, list);
        this.#send(member.socket, { type: 'presence', rootId, people: list });
      }
    }
  }

  /** Drops connections that do not answer any more. */
  #checkConnections(): void {
    for (const socket of this.#sockets.clients) {
      if (silent.has(socket)) {
        socket.terminate();
        continue;
      }
      silent.add(socket);
      socket.once('pong', () => silent.delete(socket));
      socket.ping();
    }
  }

  #self(): { deviceId: string; name: string } {
    const { peers } = this.#options;
    return { deviceId: peers.deviceId, name: peers.getName() ?? 'Unknown' };
  }

  #refuse(socket: WebSocket, reason: Refusal): void {
    this.#send(socket, { type: 'refused', reason, protocol: PROTOCOL });
    socket.close();
    setTimeout(() => socket.terminate(), 2_000).unref();
  }

  #send(socket: WebSocket, message: FromHost): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  }
}

/** What of a root someone has open. A document can be shared alone and with its project. */
const openIn = (viewing: Viewing | null, rootId: string): Pick<Person, 'itemId' | 'isEditing'> =>
  viewing && (viewing.rootId === rootId || viewing.id === rootId)
    ? { itemId: viewing.id, isEditing: viewing.isEditing }
    : { itemId: null, isEditing: false };

/** Sockets that have not answered the last ping yet. */
const silent = new WeakSet<WebSocket>();

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

const nameOf = ({ record }: { record: { name: string } | { key: string } }) =>
  'name' in record ? record.name : record.key;
