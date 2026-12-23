import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';

/** Encrypts text with a key held by the operating system. */
export interface Encryptor {
  isAvailable(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

const FILE_FIELD = 'path';

/** Values that belong to this computer only: file locations and secrets. Never synced. */
export class LocalValues {
  readonly #db: Db;
  readonly #encryptor: Encryptor;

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
  async setSecret(recordId: string, field: string, value: string): Promise<void> {
    if (!(await this.#encryptor.isAvailable())) {
      throw new AppError(
        'not_allowed',
        'This was not saved, because your system’s secure storage is not available. Unlock your keychain, then try again.',
      );
    }
    this.#write(recordId, field, 'secret', null, await this.#encryptor.encrypt(value));
  }

  async getSecret(recordId: string, field: string): Promise<string | undefined> {
    const encrypted = this.#read(recordId, field)?.encrypted;
    return encrypted ? this.#encryptor.decrypt(encrypted) : undefined;
  }

  delete(recordId: string, field: string): void {
    this.#db
      .prepare('DELETE FROM local_values WHERE record_id = ? AND field = ?')
      .run(recordId, field);
  }

  #read(recordId: string, field: string) {
    return this.#db
      .prepare('SELECT plain, encrypted FROM local_values WHERE record_id = ? AND field = ?')
      .get(recordId, field) as { plain: string | null; encrypted: Buffer | null } | undefined;
  }

  #write(
    recordId: string,
    field: string,
    kind: 'secret' | 'file_path',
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
