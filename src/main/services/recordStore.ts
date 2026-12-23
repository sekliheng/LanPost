import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { RecordEvent } from '../../shared/ipc.ts';
import type { ChangeOperation, RecordMeta } from '../../shared/records.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { EventBus } from './events.ts';

/** Who is making a change. */
export interface Actor {
  deviceId: string;
}

export interface RecordType<T extends RecordMeta> {
  type: RecordEvent['recordType'];
  /** How the record is named in messages to the user. */
  label: string;
  table: string;
  schema: z.ZodType<T>;
  /** Editable fields and their columns. Only these can be written. */
  columns: Record<Exclude<keyof T, keyof RecordMeta>, string>;
}

type Fields<T extends RecordMeta> = Omit<T, keyof RecordMeta>;

const metaColumns: Record<keyof RecordMeta, string> = {
  id: 'id',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  updatedBy: 'updated_by',
  revision: 'revision',
  deletedAt: 'deleted_at',
};

/**
 * The only code that writes records. Each write bumps the revision and adds a
 * change log entry in one transaction, and events go out after it commits.
 */
export class RecordStore {
  readonly #db: Db;
  readonly #events: EventBus;
  #pending: RecordEvent[] = [];

  constructor(db: Db, events: EventBus) {
    this.#db = db;
    this.#events = events;
  }

  /** Groups several writes. All are saved, or none, and events wait for the commit. */
  transaction<R>(work: () => R): R {
    if (this.#db.inTransaction) return work();
    this.#pending = [];
    const result = this.#db.transaction(work).immediate();
    const events = this.#pending;
    this.#pending = [];
    for (const event of events) this.#events.emit(event);
    return result;
  }

  list<T extends RecordMeta>(type: RecordType<T>): T[] {
    return this.#db
      .prepare(`${this.#select(type)} WHERE deleted_at IS NULL ORDER BY position, created_at, id`)
      .all()
      .map((row) => type.schema.parse(row));
  }

  /** Finds a record. Deleted ones count as missing unless asked for. */
  get<T extends RecordMeta>(type: RecordType<T>, id: string, includeDeleted = false): T {
    const row = this.#db.prepare(`${this.#select(type)} WHERE id = ?`).get(id);
    const record = row === undefined ? undefined : type.schema.parse(row);
    if (!record || (record.deletedAt !== null && !includeDeleted)) {
      throw new AppError('not_found', `This ${type.label} no longer exists.`);
    }
    return record;
  }

  create<T extends RecordMeta>(type: RecordType<T>, fields: Fields<T>, actor: Actor): T {
    const now = Date.now();
    const record = type.schema.parse({
      ...fields,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
      updatedBy: actor.deviceId,
      revision: 1,
      deletedAt: null,
    });
    return this.transaction(() => {
      const columns = this.#columns(type);
      const names = columns.map(([, column]) => column).join(', ');
      const values = columns.map(([field]) => `@${field}`).join(', ');
      this.#db.prepare(`INSERT INTO ${type.table} (${names}) VALUES (${values})`).run(record);
      this.#log(type, record, 'create', Object.keys(type.columns));
      return record;
    });
  }

  update<T extends RecordMeta>(
    type: RecordType<T>,
    id: string,
    changes: Partial<Fields<T>>,
    actor: Actor,
  ): T {
    return this.transaction(() => {
      const before = this.get(type, id);
      const after = type.schema.parse({ ...before, ...changes });
      const changed = (Object.keys(type.columns) as (keyof T)[]).filter(
        (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
      );
      if (changed.length === 0) return before;
      return this.#write(type, after, 'update', changed.map(String), actor);
    });
  }

  /** Marks a record as deleted, so it can be undone and peers can be told. */
  delete<T extends RecordMeta>(type: RecordType<T>, id: string, actor: Actor): T {
    return this.transaction(() => {
      const record = this.get(type, id);
      return this.#write(type, { ...record, deletedAt: Date.now() }, 'delete', [], actor);
    });
  }

  restore<T extends RecordMeta>(type: RecordType<T>, id: string, actor: Actor): T {
    return this.transaction(() => {
      const record = this.get(type, id, true);
      if (record.deletedAt === null) return record;
      return this.#write(type, { ...record, deletedAt: null }, 'restore', [], actor);
    });
  }

  #write<T extends RecordMeta>(
    type: RecordType<T>,
    record: T,
    operation: ChangeOperation,
    changedFields: string[],
    actor: Actor,
  ): T {
    const next: T = {
      ...record,
      updatedAt: Date.now(),
      updatedBy: actor.deviceId,
      revision: record.revision + 1,
    };
    const assignments = this.#columns(type)
      .filter(([field]) => field !== 'id')
      .map(([field, column]) => `${column} = @${field}`)
      .join(', ');
    this.#db.prepare(`UPDATE ${type.table} SET ${assignments} WHERE id = @id`).run(next);
    this.#log(type, next, operation, changedFields);
    return next;
  }

  #log<T extends RecordMeta>(
    type: RecordType<T>,
    record: T,
    operation: ChangeOperation,
    changedFields: string[],
  ): void {
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO change_log
           (record_type, record_id, operation, revision, changed_fields, changed_by, changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        type.type,
        record.id,
        operation,
        record.revision,
        JSON.stringify(changedFields),
        record.updatedBy,
        record.updatedAt,
      );
    this.#pending.push({
      type: 'record',
      recordType: type.type,
      operation,
      seq: Number(lastInsertRowid),
      record,
    } as unknown as RecordEvent);
  }

  #columns<T extends RecordMeta>(type: RecordType<T>): [string, string][] {
    return Object.entries({ ...metaColumns, ...type.columns });
  }

  #select<T extends RecordMeta>(type: RecordType<T>): string {
    const columns = this.#columns(type).map(([field, column]) => `${column} AS "${field}"`);
    return `SELECT ${columns.join(', ')} FROM ${type.table}`;
  }
}
