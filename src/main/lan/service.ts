import type { Invite, LanPeer, LanState } from '../../shared/lan.ts';
import { parseAddress } from '../../shared/lan.ts';
import type { Services } from '../services/index.ts';
import { AppError } from '../services/errors.ts';
import type { Identity } from '../services/peers.ts';
import {
  describeDialError,
  dialAny,
  HostSession,
  isBlockedBySystem,
  RefusedError,
  WrongDeviceError,
} from './client.ts';
import type { Discovery, NearbyDevice, StartDiscovery } from './discovery.ts';
import { LanHost } from './host.ts';
import { createIdentity, fingerprintOf } from './identity.ts';
import { decodeInvite } from './inviteCode.ts';

const MAX_RETRY_MS = 30_000;

export interface LanOptions {
  bindAddress: string;
  /** IPv4 addresses that others can reach. */
  addresses: () => string[];
  startDiscovery: StartDiscovery;
}

interface Running {
  identity: Identity;
  fingerprint: string;
  host: LanHost;
  port: number;
  discovery: Discovery | undefined;
}

/** Our connection to someone we have joined. */
interface Link {
  status: NonNullable<LanPeer['link']>['status'];
  message: string | null;
  session: HostSession | undefined;
  dialing: AbortController | undefined;
  retry: ReturnType<typeof setTimeout> | undefined;
  failures: number;
  /** Where the wrong device answered, so that a new address is tried again. */
  wrongAddresses: string;
}

interface Joining {
  state: NonNullable<LanState['joining']>;
  workspaceId: string;
  controller: AbortController;
  session: HostSession | undefined;
  hostId: string | null;
  finish: (() => void) | undefined;
}

/** Everything about sharing on the local network, for the UI. */
export class LanService {
  readonly #services: Services;
  readonly #options: LanOptions;
  readonly #links = new Map<string, Link>();
  #running: Running | undefined;
  #status: LanState['status'] = 'off';
  #error: string | null = null;
  #isIdentityLost = false;
  #isNetworkBlocked = false;
  #fingerprint: string | null = null;
  #nearby: NearbyDevice[] = [];
  #joining: Joining | undefined;
  #viewing: { projectId: string; id: string } | null = null;
  #wanted: { isOn: boolean; port: number };
  #switching: Promise<void> = Promise.resolve();
  #isAnnouncing = false;
  #isSyncing = false;
  /** The app is closing, and the database with it. */
  #isStopped = false;
  readonly #stopListening: () => void;

  constructor(services: Services, options: LanOptions) {
    this.#services = services;
    this.#options = options;
    this.#wanted = { isOn: false, port: 0 };
    this.#stopListening = services.events.subscribe((event) => {
      if (event.type === 'settings') this.#follow();
      if (event.type === 'records') this.#recordsChanged();
    });
  }

  /** Turns sharing on if the user had it on. */
  start(): Promise<void> {
    this.#follow();
    return this.#switching;
  }

  async stop(): Promise<void> {
    this.#stopListening();
    this.#wanted = { isOn: false, port: 0 };
    this.#switch();
    this.#isStopped = true;
    await this.#switching;
  }

  getState(): LanState {
    const { peers } = this.#services;
    const host = this.#running?.host;
    const sharesOf = new Map<string, LanState['shares'][number]['people']>();
    for (const projectId of peers.listOffers()) sharesOf.set(projectId, []);
    for (const { projectId, peerId, role } of peers.listShares()) {
      sharesOf.set(projectId, [...(sharesOf.get(projectId) ?? []), { peerId, role }]);
    }
    return {
      status: this.#status,
      error: this.#error,
      isIdentityLost: this.#isIdentityLost,
      isNetworkBlocked: this.#isNetworkBlocked,
      port: this.#running?.port ?? null,
      addresses: this.#running ? this.#options.addresses() : [],
      device: {
        id: peers.deviceId,
        name: peers.getName(),
        suggestedName: peers.suggestName(),
        fingerprint: this.#fingerprint,
      },
      nearby: this.#nearby.map(({ deviceId, name, addresses }) => ({
        ...{ deviceId, name, address: addresses[0] ?? '' },
      })),
      requests: host?.requests ?? [],
      joining: this.#joining?.state ?? null,
      peers: peers.list().map(({ id, name, fingerprint, lastSeenAt, isHost }) => {
        const link = this.#links.get(id);
        return {
          ...{ id, name, fingerprint, lastSeenAt },
          isOnline: host?.isOnline(id) ?? false,
          link: isHost
            ? { status: link?.status ?? 'offline', message: link?.message ?? null }
            : null,
        };
      }),
      shares: [...sharesOf].map(([projectId, people]) => ({ projectId, people })),
      presence: [
        ...[...sharesOf.keys()].map((projectId) => ({
          projectId,
          people: host?.peopleIn(projectId) ?? [],
        })),
        ...[...this.#links.values()].flatMap(({ session }) => session?.presence ?? []),
      ].filter(({ people }) => people.length > 0),
    };
  }

  setName(name: string): void {
    this.#services.peers.setName(name);
    this.#running?.host.tellPresence();
    if (this.#running) this.#restartDiscovery(this.#running);
    this.#changed();
  }

  /** Makes a new key and certificate. Everyone has to pair with this device again. */
  async resetIdentity(): Promise<void> {
    await this.#services.peers.setIdentity(await createIdentity());
    this.#isIdentityLost = false;
    this.#restart();
    await this.#switching;
  }

  invite(projectId: string): Invite {
    const { host, port } = this.#requireOn();
    if (this.#options.addresses().length === 0) {
      throw new AppError(
        'not_allowed',
        'This computer is not connected to a local network. Connect to one, then try again.',
      );
    }
    const invite = host.invite(projectId, 'viewer', port);
    this.#changed();
    return invite;
  }

  offer(projectId: string): void {
    this.#requireOn();
    this.#services.peers.offer(projectId, 'viewer');
    this.#sharesChanged();
  }

  stopSharing(projectId: string): void {
    this.#services.peers.stopSharing(projectId);
    this.#sharesChanged();
  }

  grant(projectId: string, peerId: string): void {
    if (!this.#services.peers.get(peerId)) {
      throw new AppError('not_found', 'You are no longer paired with this device.');
    }
    this.#services.peers.share(projectId, peerId, 'viewer');
    this.#sharesChanged();
  }

  revoke(projectId: string, peerId: string): void {
    this.#services.peers.unshare(projectId, peerId);
    this.#sharesChanged();
  }

  /** Ends trust in both directions. Their projects are removed from here. */
  forgetPeer(peerId: string): void {
    this.#dropHost(peerId);
    this.#services.peers.forget(peerId);
    this.#sharesChanged();
  }

  answer(requestId: string, projectIds: readonly string[] | null): void {
    const { host } = this.#requireOn();
    for (const projectId of projectIds ?? []) this.#services.peers.offer(projectId, 'viewer');
    host.answer(requestId, projectIds);
    this.#changed();
  }

  /** Tells people who follow the same project what this user has open. */
  setViewing(item: { projectId: string; id: string } | null): void {
    if (JSON.stringify(item) === JSON.stringify(this.#viewing)) return;
    this.#viewing = item;
    this.#running?.host.setViewing(item);
    for (const [peerId, { session }] of this.#links) {
      if (session) this.#tellViewing(peerId, session);
    }
  }

  joinWithCode(code: string, workspaceId: string): void {
    const { addresses, port, fingerprint, token } = decodeInvite(code);
    const targets = addresses.map((address) => `${address}:${port}`);
    this.#join(targets, workspaceId, { token, fingerprint });
  }

  joinAddress(address: string, workspaceId: string): void {
    const parsed = parseAddress(address);
    if (!parsed) {
      throw new AppError(
        'invalid_input',
        'Enter an address such as 192.168.0.5, with the port after a colon if it is not the usual one.',
      );
    }
    this.#join([parsed], workspaceId, null);
  }

  joinNearby(deviceId: string, workspaceId: string): void {
    const device = this.#nearby.find((d) => d.deviceId === deviceId);
    if (!device) throw new AppError('not_found', 'This device is no longer on the network.');
    this.#join(device.addresses, workspaceId, null);
  }

  /** The user has compared the fingerprints on both screens. */
  confirmJoin(): void {
    if (!this.#joining?.state.fingerprint) return;
    this.#joining.state = { ...this.#joining.state, isConfirmed: true };
    this.#joining.finish?.();
    this.#changed();
  }

  /** Also closes the message about a failed attempt. */
  cancelJoin(): void {
    const joining = this.#joining;
    this.#joining = undefined;
    joining?.controller.abort();
    joining?.session?.end(new Error('Cancelled'));
    this.#changed();
  }

  /** Tries again now. */
  reconnect(peerId: string): void {
    this.#requireOn();
    const link = this.#links.get(peerId);
    if (link) this.#connect(peerId, link);
  }

  /** Gives up access to a project someone shares with us. */
  leave(projectId: string): void {
    const peerId = this.#services.library.hostOf(projectId);
    if (peerId === null) return;
    const session = this.#links.get(peerId)?.session;
    if (!session) {
      throw new AppError(
        'not_allowed',
        'Its owner is offline, so they cannot be told. Try again when they are online, or remove them under Network.',
      );
    }
    session.send({ type: 'leave', projectId });
  }

  // Turning on and off

  #follow(): void {
    const { lanEnabled, lanPort } = this.#services.settings.get();
    if (lanEnabled === this.#wanted.isOn && lanPort === this.#wanted.port) return;
    this.#wanted = { isOn: lanEnabled, port: lanPort };
    this.#restart();
  }

  #restart(): void {
    if (this.#wanted.isOn) this.#status = 'starting';
    this.#switch();
    this.#changed();
  }

  /** One at a time, so that quick changes end in the state that was asked for last. */
  #switch(): void {
    this.#switching = this.#switching.then(async () => {
      await this.#turnOff();
      if (this.#wanted.isOn) await this.#turnOn(this.#wanted.port);
      this.#changed();
    });
  }

  async #turnOn(port: number): Promise<void> {
    const { peers, sharedProjects } = this.#services;
    let host: LanHost | undefined;
    try {
      if (peers.getName() === null) {
        throw new AppError('not_allowed', 'Choose a name for this device first.');
      }
      const identity = await this.#loadIdentity();
      const fingerprint = fingerprintOf(identity);
      this.#fingerprint = fingerprint;
      host = new LanHost({
        ...{ identity, fingerprint, peers, projects: sharedProjects },
        bindAddress: this.#options.bindAddress,
        addresses: this.#options.addresses,
        onChange: () => this.#changed(),
        notify: (message) => this.#notify(message),
      });
      const actual = await host.start(port);
      host.setViewing(this.#viewing);
      const running: Running = { identity, fingerprint, host, port: actual, discovery: undefined };
      this.#running = running;
      this.#status = 'on';
      this.#error = null;
      this.#restartDiscovery(running);
      for (const { id, isHost } of peers.list()) if (isHost) this.#addLink(id);
    } catch (error) {
      await host?.stop();
      this.#status = 'error';
      this.#error = this.#describeStartError(error, port);
    }
  }

  async #turnOff(): Promise<void> {
    if (this.#joining) this.cancelJoin();
    for (const peerId of [...this.#links.keys()]) this.#removeLink(peerId);
    const running = this.#running;
    this.#running = undefined;
    this.#nearby = [];
    this.#isNetworkBlocked = false;
    this.#error = null;
    if (!this.#wanted.isOn) this.#status = 'off';
    await Promise.all([running?.host.stop(), running?.discovery?.stop()]);
  }

  async #loadIdentity(): Promise<Identity> {
    const { peers } = this.#services;
    if (!peers.hasIdentity()) await peers.setIdentity(await createIdentity());
    try {
      const identity = await peers.getIdentity();
      if (identity) return identity;
    } catch (error) {
      console.error('The LAN identity cannot be decrypted', error);
    }
    this.#isIdentityLost = true;
    throw new AppError(
      'not_allowed',
      'This device’s key cannot be read, because your system’s secure storage has changed or is locked.',
    );
  }

  #describeStartError(error: unknown, port: number): string {
    if (error instanceof AppError) return error.message;
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EADDRINUSE') {
      return `Port ${port} and the ones after it are in use. Choose another port.`;
    }
    if (code === 'EACCES') return `The system does not allow port ${port}. Choose another port.`;
    console.error('LAN sharing could not start', error);
    return 'LAN sharing could not start. Try turning it off and on again.';
  }

  #restartDiscovery(running: Running): void {
    const { peers } = this.#services;
    void running.discovery?.stop();
    running.discovery = this.#options.startDiscovery({
      deviceId: peers.deviceId,
      name: peers.getName() ?? '',
      port: running.port,
      onChange: (devices) => {
        if (this.#running !== running) return;
        this.#nearby = devices;
        this.#isNetworkBlocked = false;
        for (const [peerId, link] of this.#links) this.#noticeNearby(peerId, link);
        this.#changed();
      },
      onError: (error) => {
        if (this.#running !== running) return;
        const isBlocked = isBlockedBySystem(error);
        if (!isBlocked) console.error('LAN discovery', error.message);
        if (!isBlocked || this.#isNetworkBlocked) return;
        this.#isNetworkBlocked = true;
        this.#changed();
      },
    });
  }

  #requireOn(): Running {
    if (this.#running) return this.#running;
    throw new AppError('not_allowed', 'Turn on LAN sharing first.');
  }

  // Joining someone

  #join(
    addresses: readonly string[],
    workspaceId: string,
    code: { token: string; fingerprint: string } | null,
  ): void {
    const { identity, fingerprint: own } = this.#requireOn();
    if (code?.fingerprint === own) {
      throw new AppError('invalid_input', 'This code is from your own device.');
    }
    this.cancelJoin();
    const address = addresses[0] ?? '';
    const joining: Joining = {
      state: {
        ...{ address, name: null, fingerprint: null, isConfirmed: false, isAccepted: false },
        hasCode: code !== null,
        error: null,
      },
      workspaceId,
      controller: new AbortController(),
      session: undefined,
      hostId: null,
      finish: undefined,
    };
    this.#joining = joining;
    this.#changed();
    const update = (changes: Partial<Joining['state']>) => {
      joining.state = { ...joining.state, ...changes };
      if (this.#joining === joining) this.#changed();
    };
    const fail = (message: string) => {
      // Once it is finished, the link reports problems.
      if (this.#joining === joining && joining.state.error === null) update({ error: message });
    };
    const { signal } = joining.controller;
    dialAny(addresses, identity, code?.fingerprint ?? null, signal).then(
      (dialed) => {
        if (signal.aborted) return dialed.socket.terminate();
        if (dialed.fingerprint === own) {
          dialed.socket.terminate();
          return fail('This is your own device.');
        }
        update({ address: dialed.address, fingerprint: dialed.fingerprint });
        joining.session = this.#startJoin(joining, dialed, code?.token, update, fail);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        fail(
          error instanceof WrongDeviceError
            ? 'The device that answered does not have the certificate from this code, so nothing was sent to it. Ask for a new code.'
            : describeDialError(error, address),
        );
      },
    );
  }

  #startJoin(
    joining: Joining,
    dialed: Awaited<ReturnType<typeof dialAny>>,
    token: string | undefined,
    update: (changes: Partial<Joining['state']>) => void,
    fail: (message: string) => void,
  ): HostSession {
    const { peers, sharedProjects } = this.#services;
    const { fingerprint, address } = dialed;
    const { identity } = this.#requireOn();
    /** Refuses a device whose ID we know with another certificate. */
    const meet = ({ deviceId, name }: { deviceId: string; name: string }): boolean => {
      if (peers.identify(deviceId, fingerprint) === 'changed') {
        const known = peers.get(deviceId)?.name ?? name;
        fail(changedText(known));
        session.end(new Error('Certificate changed'));
        return false;
      }
      joining.hostId = deviceId;
      update({ name });
      return true;
    };
    const link: { current: Link | undefined } = { current: undefined };
    const session: HostSession = new HostSession(
      {
        ...{ dialed, identity, peers, projects: sharedProjects },
        join: token === undefined ? { how: 'ask' } : { how: 'code', token },
      },
      {
        onPending: (host) => void meet(host),
        onWelcome: (host) => {
          if (!meet(host)) return;
          update({ isAccepted: true });
          joining.finish = () => {
            if (this.#joining !== joining) return;
            this.#joining = undefined;
            peers.trust({ id: host.deviceId, name: host.name, fingerprint });
            peers.setHost(host.deviceId, { address, workspaceId: joining.workspaceId });
            this.#removeLink(host.deviceId);
            link.current = this.#newLink(host.deviceId);
            this.#attach(host.deviceId, link.current, session);
          };
          // The code already told us which certificate to expect.
          if (joining.state.hasCode || joining.state.isConfirmed) joining.finish();
        },
        ...this.#sessionEvents(() => joining.hostId ?? ''),
        onEnd: (error) => {
          if (link.current && joining.hostId) {
            this.#ended(joining.hostId, link.current, session, error);
          } else fail(error.message);
        },
      },
    );
    return session;
  }

  // Staying connected to people we have joined

  #newLink(peerId: string): Link {
    const link: Link = {
      ...{ status: 'connecting', message: null, session: undefined, dialing: undefined },
      ...{ retry: undefined, failures: 0, wrongAddresses: '' },
    };
    this.#links.set(peerId, link);
    return link;
  }

  #addLink(peerId: string): void {
    this.#connect(peerId, this.#newLink(peerId));
  }

  #removeLink(peerId: string): void {
    const link = this.#links.get(peerId);
    this.#links.delete(peerId);
    clearTimeout(link?.retry);
    link?.dialing?.abort();
    link?.session?.end(new Error('Closed'));
  }

  #addressesOf(peerId: string): string[] {
    const nearby = this.#nearby.find((device) => device.deviceId === peerId)?.addresses ?? [];
    const last = this.#services.peers.get(peerId)?.lastAddress;
    return [...new Set([...nearby, ...(last ? [last] : [])])];
  }

  /** Someone we follow has appeared, or has a new address. */
  #noticeNearby(peerId: string, link: Link): void {
    if (link.session || link.dialing) return;
    if (!this.#nearby.some((device) => device.deviceId === peerId)) return;
    if (link.wrongAddresses === this.#addressesOf(peerId).join()) return;
    this.#connect(peerId, link);
  }

  #connect(peerId: string, link: Link): void {
    const running = this.#running;
    const peer = this.#services.peers.get(peerId);
    if (!running || !peer || link.session || link.dialing) return;
    clearTimeout(link.retry);
    link.status = 'connecting';
    const dialing = new AbortController();
    link.dialing = dialing;
    this.#changed();
    const addresses = this.#addressesOf(peerId);
    dialAny(addresses, running.identity, peer.fingerprint, dialing.signal).then(
      (dialed) => {
        link.dialing = undefined;
        if (dialing.signal.aborted) return dialed.socket.terminate();
        const { peers, sharedProjects: projects } = this.#services;
        const session: HostSession = new HostSession(
          { dialed, identity: running.identity, join: { how: 'member' }, peers, projects },
          {
            onPending: () => undefined,
            onWelcome: ({ deviceId, name }) => {
              if (deviceId !== peerId) {
                session.end(new Error('The other device has changed its ID.'));
                return;
              }
              peers.seen(peerId, name);
              peers.setAddress(peerId, dialed.address);
              this.#attach(peerId, link, session);
            },
            ...this.#sessionEvents(() => peerId),
            onEnd: (error) => this.#ended(peerId, link, session, error),
          },
        );
        link.session = session;
      },
      (error: unknown) => {
        link.dialing = undefined;
        if (dialing.signal.aborted) return;
        if (error instanceof WrongDeviceError) {
          link.status = 'blocked';
          link.message = changedText(peer.name);
          link.wrongAddresses = addresses.join();
        } else {
          this.#retryLater(peerId, link, describeDialError(error, addresses[0] ?? peer.name));
        }
        this.#changed();
      },
    );
  }

  #attach(peerId: string, link: Link, session: HostSession): void {
    const { peers, workspaces } = this.#services;
    link.session = session;
    link.status = 'connected';
    link.message = null;
    link.failures = 0;
    link.wrongAddresses = '';
    const list = workspaces.list();
    const wanted = peers.get(peerId)?.workspaceId;
    const workspaceId = (list.find(({ id }) => id === wanted) ?? list[0])?.id ?? '';
    session.follow(peerId, workspaceId);
    this.#tellViewing(peerId, session);
    this.#changed();
  }

  #sessionEvents(peerId: () => string) {
    const nameOf = () => this.#services.peers.get(peerId())?.name ?? 'The other person';
    return {
      onPresence: () => this.#changed(),
      onLost: (names: string[]) => {
        const list = names.map((name) => `“${name}”`).join(', ');
        this.#notify(`${list} from ${nameOf()} is no longer shared with you.`);
      },
      onOmitted: (name: string) =>
        this.#notify(`“${name}” from ${nameOf()} is too large to be shared.`, 'error'),
    };
  }

  #ended(peerId: string, link: Link, session: HostSession, error: Error): void {
    if (link.session !== session || this.#links.get(peerId) !== link) return;
    link.session = undefined;
    if (error instanceof RefusedError) {
      if (error.reason === 'not_paired') {
        const name = this.#services.peers.get(peerId)?.name;
        this.#dropHost(peerId);
        this.#notify(`${name} no longer shares anything with you.`);
        this.#changed();
        return;
      }
      if (error.reason === 'version' || error.reason === 'certificate_changed') {
        link.status = 'blocked';
        link.message = error.message;
        this.#changed();
        return;
      }
    }
    this.#services.peers.seen(peerId);
    this.#retryLater(peerId, link, error.message);
    this.#changed();
  }

  #retryLater(peerId: string, link: Link, message: string): void {
    link.status = 'offline';
    link.message = message;
    const wait = Math.min(1_000 * 2 ** link.failures, MAX_RETRY_MS);
    link.failures += 1;
    link.retry = setTimeout(() => this.#connect(peerId, link), wait);
  }

  /** Stops following someone and removes the copies of their projects. */
  #dropHost(peerId: string): void {
    const { peers, sharedProjects } = this.#services;
    this.#removeLink(peerId);
    for (const id of sharedProjects.listFrom(peerId)) sharedProjects.removeProject(peerId, id);
    peers.setHost(peerId, null);
  }

  // Telling others

  #tellViewing(peerId: string, session: HostSession): void {
    const viewing = this.#viewing;
    const isTheirs = viewing && this.#services.library.hostOf(viewing.projectId) === peerId;
    session.send({ type: 'viewing', item: isTheirs ? viewing : null });
  }

  #sharesChanged(): void {
    this.#running?.host.sharesChanged();
    this.#changed();
  }

  /** Several changes in a row are sent together. */
  #recordsChanged(): void {
    if (this.#isSyncing || !this.#running) return;
    this.#isSyncing = true;
    setImmediate(() => {
      this.#isSyncing = false;
      if (this.#isStopped) return;
      this.#running?.host.recordsChanged();
      this.#changed();
    });
  }

  #notify(message: string, tone: 'info' | 'error' = 'info'): void {
    this.#services.events.emit({ type: 'notice', tone, message });
  }

  #changed(): void {
    if (this.#isAnnouncing || this.#isStopped) return;
    this.#isAnnouncing = true;
    setImmediate(() => {
      this.#isAnnouncing = false;
      if (this.#isStopped) return;
      this.#services.events.emit({ type: 'lan', state: this.getState() });
    });
  }
}

const changedText = (name: string) =>
  `The device that answered does not have the certificate you trust for ${name}, so nothing was sent to it. This happens if ${name} reset their identity or another computer now has their address, but it can also mean that someone is posing as them. Ask ${name}. If they did reset it, remove them here and pair again.`;
