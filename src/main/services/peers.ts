import { userInfo } from 'node:os';
import { deviceNameSchema, type Role, type RootType } from '../../shared/lan.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { Encryptor } from './localValues.ts';

/** A device whose certificate the user has accepted. */
export interface Peer {
  id: string;
  name: string;
  fingerprint: string;
  lastAddress: string | null;
  lastSeenAt: number | null;
  /** We have joined them, so their projects are cached here. */
  isHost: boolean;
  /** Where their projects appear. */
  workspaceId: string | null;
}

export interface Identity {
  certificate: string;
  privateKey: string;
}

export interface Offer {
  rootId: string;
  role: Role;
}

export interface Share extends Offer {
  type: RootType;
  peerId: string;
  /** When it was shared with them first. */
  since: number;
}

/** For rows of shares and offers: neither the item nor what it is in has been deleted. */
const isShown = `item_id IN (
  SELECT p.id FROM projects p JOIN workspaces w ON w.id = p.workspace_id
    WHERE p.deleted_at IS NULL AND w.deleted_at IS NULL
  UNION ALL
  SELECT d.id FROM documents d JOIN projects p ON p.id = d.project_id
    JOIN workspaces w ON w.id = p.workspace_id
    WHERE d.deleted_at IS NULL AND p.deleted_at IS NULL AND w.deleted_at IS NULL)`;

/** This device's identity, the devices it trusts, and what they may see. */
export class PeerService {
  readonly #db: Db;
  readonly #encryptor: Encryptor;
  readonly #deviceId: string;

  constructor(db: Db, encryptor: Encryptor, deviceId: string) {
    this.#db = db;
    this.#encryptor = encryptor;
    this.#deviceId = deviceId;
  }

  get deviceId(): string {
    return this.#deviceId;
  }

  getName(): string | null {
    return this.#db.prepare('SELECT display_name FROM device').pluck().get() as string | null;
  }

  setName(name: string): void {
    this.#db.prepare('UPDATE device SET display_name = ?').run(deviceNameSchema.parse(name));
  }

  /** The name of the user's account, as a starting point. */
  suggestName(): string {
    try {
      return deviceNameSchema.safeParse(userInfo().username).data ?? '';
    } catch {
      return '';
    }
  }

  hasIdentity(): boolean {
    return this.#db.prepare('SELECT certificate FROM device').pluck().get() !== null;
  }

  async getIdentity(): Promise<Identity | undefined> {
    const row = this.#db
      .prepare('SELECT certificate, encrypted_private_key AS key FROM device')
      .get() as { certificate: string | null; key: Buffer | null };
    if (row.certificate === null || row.key === null) return undefined;
    return {
      certificate: row.certificate,
      privateKey: await this.#encryptor.decrypt(row.key),
    };
  }

  async setIdentity({ certificate, privateKey }: Identity): Promise<void> {
    if (!(await this.#encryptor.isAvailable())) {
      throw new AppError(
        'not_allowed',
        'Your system’s secure storage is not available, so this device’s key cannot be kept safely. Unlock your keychain, then try again.',
      );
    }
    const key = await this.#encryptor.encrypt(privateKey);
    this.#db
      .prepare('UPDATE device SET certificate = ?, encrypted_private_key = ?')
      .run(certificate, key);
  }

  list(): Peer[] {
    return this.#select('ORDER BY display_name COLLATE NOCASE, id', []);
  }

  get(id: string): Peer | undefined {
    return this.#select('WHERE id = ?', [id])[0];
  }

  /**
   * Finds a trusted device by its certificate. "changed" means that its ID or its certificate
   * belongs to a device we know, but not both.
   */
  identify(id: string, fingerprint: string): Peer | 'changed' | undefined {
    const [first, ...others] = this.#select('WHERE id = ? OR certificate_fingerprint = ?', [
      id,
      fingerprint,
    ]);
    if (!first) return undefined;
    const isSame = first.id === id && first.fingerprint === fingerprint;
    return isSame && others.length === 0 ? first : 'changed';
  }

  /** Saves trust in a certificate. Never replaces the certificate of a known device. */
  trust({ id, name, fingerprint }: Pick<Peer, 'id' | 'name' | 'fingerprint'>): void {
    if (this.identify(id, fingerprint) === 'changed') {
      throw new AppError('not_allowed', 'This device’s certificate has changed.');
    }
    const now = Date.now();
    this.#db
      .prepare(
        `INSERT INTO peers (id, created_at, updated_at, updated_by, revision, display_name,
           certificate_fingerprint, last_seen_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name,
           updated_at = excluded.updated_at, revision = revision + 1,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(id, now, now, this.#deviceId, deviceNameSchema.parse(name), fingerprint, now);
  }

  seen(id: string, name?: string): void {
    this.#db
      .prepare(
        'UPDATE peers SET last_seen_at = ?, display_name = coalesce(?, display_name) WHERE id = ?',
      )
      .run(Date.now(), name ?? null, id);
  }

  setHost(id: string, host: { address: string; workspaceId: string } | null): void {
    this.#db
      .prepare(
        `UPDATE peers SET is_host = ?, last_address = coalesce(?, last_address),
           workspace_id = coalesce(?, workspace_id) WHERE id = ?`,
      )
      .run(host ? 1 : 0, host?.address ?? null, host?.workspaceId ?? null, id);
  }

  setAddress(id: string, address: string): void {
    this.#db.prepare('UPDATE peers SET last_address = ? WHERE id = ?').run(address, id);
  }

  /** Also removes what was shared with them. Their cached projects must be removed first. */
  forget(id: string): void {
    this.#db.prepare('DELETE FROM peers WHERE id = ?').run(id);
  }

  /** Everything that is shared and still exists. */
  listShares(): Share[] {
    return this.#db
      .prepare(
        `SELECT item_id AS rootId, item_type AS type, peer_id AS peerId, role,
           shares.created_at AS since
         FROM shares WHERE ${isShown} ORDER BY shares.created_at`,
      )
      .all() as Share[];
  }

  /** What one person can reach. A document whose project they have as well comes with that. */
  sharesOf(peerId: string): { roots: Share[]; covered: string[] } {
    const all = this.listShares().filter((share) => share.peerId === peerId);
    const projects = new Set(all.map(({ rootId }) => rootId));
    const covered = all.filter(
      ({ rootId, type }) => type === 'document' && projects.has(this.#projectOf(rootId) ?? ''),
    );
    return {
      roots: all.filter((share) => !covered.includes(share)),
      covered: covered.map(({ rootId }) => rootId),
    };
  }

  listOffers(): Offer[] {
    return this.#db
      .prepare(
        `SELECT item_id AS rootId, role FROM offers WHERE ${isShown} ORDER BY offers.created_at`,
      )
      .all() as Offer[];
  }

  offer(rootId: string, role: Role): void {
    this.#db
      .prepare(
        `INSERT INTO offers (item_type, item_id, role, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET role = excluded.role`,
      )
      .run(this.#requireOwn(rootId), rootId, role, Date.now());
  }

  share(rootId: string, peerId: string, role: Role): void {
    this.offer(rootId, role);
    const now = Date.now();
    this.#db
      .prepare(
        `INSERT INTO shares (id, created_at, updated_at, updated_by, revision, item_type, item_id,
           peer_id, role)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT (item_type, item_id, peer_id) DO UPDATE SET role = excluded.role,
           updated_at = excluded.updated_at, revision = revision + 1`,
      )
      .run(
        ...[crypto.randomUUID(), now, now, this.#deviceId, this.#requireOwn(rootId)],
        ...[rootId, peerId, role],
      );
  }

  unshare(rootId: string, peerId: string): void {
    this.#db.prepare('DELETE FROM shares WHERE item_id = ? AND peer_id = ?').run(rootId, peerId);
  }

  stopSharing(rootId: string): void {
    this.#db.transaction(() => {
      this.#db.prepare(`DELETE FROM shares WHERE item_id = ?`).run(rootId);
      this.#db.prepare(`DELETE FROM offers WHERE item_id = ?`).run(rootId);
    })();
  }

  #projectOf(documentId: string): string | null {
    const found = this.#db.prepare('SELECT project_id FROM documents WHERE id = ?').pluck();
    return (found.get(documentId) as string | null | undefined) ?? null;
  }

  /** What someone shares with us is not ours to share. Returns what it is. */
  #requireOwn(rootId: string): RootType {
    const found = this.#db
      .prepare(
        `SELECT 'project' AS type, host_peer_id AS host FROM projects
           WHERE id = @rootId AND deleted_at IS NULL
         UNION ALL
         SELECT 'document', coalesce(d.host_peer_id, p.host_peer_id) FROM documents d
           LEFT JOIN projects p ON p.id = d.project_id
           WHERE d.id = @rootId AND d.deleted_at IS NULL AND p.deleted_at IS NULL`,
      )
      .get({ rootId }) as { type: RootType; host: string | null } | undefined;
    if (!found) throw new AppError('not_found', 'This item no longer exists.');
    if (found.host !== null) {
      throw new AppError('not_allowed', `Only the owner of a ${found.type} can share it.`);
    }
    return found.type;
  }

  #select(where: string, values: unknown[]): Peer[] {
    const rows = this.#db
      .prepare(
        `SELECT id, display_name AS name, certificate_fingerprint AS fingerprint,
           last_address AS lastAddress, last_seen_at AS lastSeenAt, is_host AS isHost,
           workspace_id AS workspaceId FROM peers ${where}`,
      )
      .all(...values) as (Omit<Peer, 'isHost'> & { isHost: number })[];
    return rows.map((row) => ({ ...row, isHost: row.isHost === 1 }));
  }
}
