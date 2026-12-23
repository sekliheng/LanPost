import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';

/** Encrypts text with a key held by the operating system. */
export interface Encryptor {
  isAvailable(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

const FILE_FIELD = 'path';
/** Marks secrets typed in auth fields, which are found through the ID in the record. */
export const AUTH_FIELD = 'auth';

type Kind = 'secret' | 'variable' | 'file_path';

/** Values that belong to this computer only: file locations and secrets. Never synced. */
export class LocalValues {
  readonly #db: Db;
  readonly #encryptor: Encryptor;
  #writing: Promise<unknown> = Promise.resolve();

  constructor(db: Db, encryptor: Encryptor) {
    this.#db = db;
    this.#encryptor = encryptor;
  }

  setFilePath(fileId: string, path: string): void {
    this.#write(fileId, FILE_FIELD, 'file_path', path, null);
  }

  getFilePath(fileId: string): string | undefined {
    return this.#read(fileId, FILE_FIELD)?.plain ?? undefined;
  }

  /** Encrypts and saves. Fails rather than storing plain text. */
  setSecret(recordId: string, field: string, value: string): Promise<void> {
    return this.#inOrder(() => this.#encrypt(recordId, field, value));
  }

  /** Encrypting takes a moment. This waits its turn, so the last change wins. */
  remove(recordId: string, field: string): Promise<void> {
    return this.#inOrder(() => Promise.resolve(this.delete(recordId, field)));
  }

  #inOrder(work: () => Promise<void>): Promise<void> {
    const next = this.#writing.then(work);
    this.#writing = next.catch(() => undefined);
    return next;
  }

  async #encrypt(recordId: string, field: string, value: string): Promise<void> {
    await this.#requireEncryption();
    this.#write(recordId, field, 'secret', null, await this.#encryptor.encrypt(value));
  }

  async #requireEncryption(): Promise<void> {
    if (!(await this.#encryptor.isAvailable())) {
      throw new AppError(
        'not_allowed',
        'This was not saved, because your system’s secure storage is not available. Unlock your keychain, then try again.',
      );
    }
  }

  /** Encrypts without saving, so that records and their secrets can be saved together. */
  async seal<K>(values: ReadonlyMap<K, string>): Promise<Map<K, Buffer>> {
    const sealed = new Map<K, Buffer>();
    if (values.size > 0) await this.#requireEncryption();
    for (const [key, value] of values) sealed.set(key, await this.#encryptor.encrypt(value));
    return sealed;
  }

  putSealed(recordId: string, field: string, data: Buffer): void {
    this.#write(recordId, field, 'secret', null, data);
  }

  /** Waits for changes that are still being saved. */
  async getSecret(recordId: string, field: string): Promise<string | undefined> {
    await this.#writing;
    const encrypted = this.#read(recordId, field)?.encrypted;
    return encrypted ? this.#encryptor.decrypt(encrypted) : undefined;
  }

  setPlain(recordId: string, field: string, value: string): void {
    this.#write(recordId, field, 'variable', value, null);
  }

  getPlain(recordId: string, field: string): string | undefined {
    const found = this.#read(recordId, field);
    return found?.kind === 'variable' ? (found.plain ?? undefined) : undefined;
  }

  kindOf(recordId: string, field: string): Kind | undefined {
    return this.#read(recordId, field)?.kind;
  }

  /** Gives a copied record the same values as the original. Keeps values it already has. */
  copy(fromId: string, toId: string): void {
    this.#db
      .prepare(
        `INSERT INTO local_values (record_id, field, kind, plain, encrypted, updated_at)
         SELECT ?, field, kind, plain, encrypted, ? FROM local_values WHERE record_id = ?
         ON CONFLICT DO NOTHING`,
      )
      .run(toId, Date.now(), fromId);
  }

  /** Removes secrets from auth fields that no request, draft or history entry uses any more. */
  removeUnusedSecrets(): void {
    const used = new Set<string>();
    const places = [
      ['projects', 'auth'],
      ['folders', 'auth'],
      ['requests', 'auth'],
      ['requests', 'connection'],
      ['examples', 'request'],
      ['history', 'request'],
      ['tabs', 'draft'],
      ['tabs', 'draft_base'],
    ];
    for (const [table, column] of places) {
      const rows = this.#db
        .prepare(`SELECT ${column} FROM ${table} WHERE ${column} LIKE '%"secretId":"%'`)
        .pluck()
        .iterate() as IterableIterator<string>;
      for (const text of rows) {
        for (const [, id] of text.matchAll(/"secretId":"([^"]+)"/g)) if (id) used.add(id);
      }
    }
    const saved = this.#db
      .prepare('SELECT record_id FROM local_values WHERE field = ?')
      .pluck()
      .all(AUTH_FIELD) as string[];
    this.#db.transaction(() => {
      for (const id of saved) if (!used.has(id)) this.delete(id, AUTH_FIELD);
    })();
  }

  /** Everything whose field starts with `prefix`. */
  list(prefix: string): { recordId: string; field: string; kind: Kind; plain: string | null }[] {
    return this.#db
      .prepare(
        `SELECT record_id AS recordId, field, kind, plain FROM local_values
         WHERE substr(field, 1, ?) = ? ORDER BY field`,
      )
      .all(prefix.length, prefix) as ReturnType<LocalValues['list']>;
  }

  deleteAll(recordId: string): void {
    this.#db.prepare('DELETE FROM local_values WHERE record_id = ?').run(recordId);
  }

  delete(recordId: string, field: string): void {
    this.#db
      .prepare('DELETE FROM local_values WHERE record_id = ? AND field = ?')
      .run(recordId, field);
  }

  #read(recordId: string, field: string) {
    return this.#db
      .prepare('SELECT kind, plain, encrypted FROM local_values WHERE record_id = ? AND field = ?')
      .get(recordId, field) as
      { kind: Kind; plain: string | null; encrypted: Buffer | null } | undefined;
  }

  #write(
    recordId: string,
    field: string,
    kind: Kind,
    plain: string | null,
    encrypted: Buffer | null,
  ): void {
    this.#db
      .prepare(
        `INSERT INTO local_values (record_id, field, kind, plain, encrypted, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (record_id, field) DO UPDATE SET
           kind = excluded.kind, plain = excluded.plain,
           encrypted = excluded.encrypted, updated_at = excluded.updated_at`,
      )
      .run(recordId, field, kind, plain, encrypted, Date.now());
  }
}
