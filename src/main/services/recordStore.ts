import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type {
  ChangeOperation,
  RecordChange,
  RecordMeta,
  RecordTypeName,
} from '../../shared/records.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import { fieldLabel, overlapping } from '../../shared/merge.ts';
import type { EventBus } from './events.ts';

/** Who is making a change. */
export interface Actor {
  deviceId: string;
}

export interface RecordType<T extends RecordMeta> {
  type: RecordTypeName;
  /** How the record is named in messages to the user. */
  label: string;
  table: string;
  schema: z.ZodType<T>;
  /** Editable fields and their columns. Only these can be written. */
  columns: Record<Exclude<keyof T, keyof RecordMeta>, string>;
  /** Fields stored as JSON text. */
  json?: readonly (keyof T)[];
  /** Fields stored as 0 or 1. */
  booleans?: readonly (keyof T)[];
  /** The project this record belongs to, which decides who may see its changes. */
  projectId: (record: T) => string | null;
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
  #pending: RecordChange[] = [];

  constructor(db: Db, events: EventBus) {
    this.#db = db;
    this.#events = events;
  }

  /** Groups several writes. All are saved, or none, and events wait for the commit. */
  transaction<R>(work: () => R): R {
    if (this.#db.inTransaction) return work();
    this.#pending = [];
    const result = this.#db.transaction(work).immediate();
    const changes = this.#pending;
    this.#pending = [];
    if (changes.length > 0) this.#events.emit({ type: 'records', changes });
    return result;
  }

  /** Records that are not deleted, in display order. */
  list<T extends RecordMeta>(type: RecordType<T>, filter: Partial<Fields<T>> = {}): T[] {
    const columns: Record<string, string> = type.columns;
    const conditions = Object.keys(filter).map((field) => ` AND ${columns[field]} IS @${field}`);
    return this.#db
      .prepare(
        `${this.#select(type)} WHERE deleted_at IS NULL${conditions.join('')}
         ORDER BY position, created_at, id`,
      )
      .all(filter)
      .map((row) => this.#read(type, row));
  }

  /** Finds a record. Deleted ones count as missing unless asked for. */
  get<T extends RecordMeta>(type: RecordType<T>, id: string, includeDeleted = false): T {
    const row = this.#db.prepare(`${this.#select(type)} WHERE id = ?`).get(id);
    const record = row === undefined ? undefined : this.#read(type, row);
    if (!record || (record.deletedAt !== null && !includeDeleted)) {
      throw new AppError('not_found', `This ${type.label} no longer exists.`);
    }
    return record;
  }

  /** Finds a record, also a deleted one. */
  find<T extends RecordMeta>(type: RecordType<T>, id: string): T | undefined {
    const row = this.#db.prepare(`${this.#select(type)} WHERE id = ?`).get(id);
    return row === undefined ? undefined : this.#read(type, row);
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
      this.#requireOwn(type, record);
      const columns = this.#columns(type);
      const names = columns.map(([, column]) => column).join(', ');
      const values = columns.map(([field]) => `@${field}`).join(', ');
      this.#db
        .prepare(`INSERT INTO ${type.table} (${names}) VALUES (${values})`)
        .run(this.#stored(type, record));
      this.#log(type, record, 'create', Object.keys(type.columns));
      return record;
    });
  }

  /**
   * With `base`, the revision this change started from, it fails if someone has changed the same
   * fields since. Changes to other fields are kept.
   */
  update<T extends RecordMeta>(
    type: RecordType<T>,
    id: string,
    changes: Partial<Fields<T>>,
    actor: Actor,
    base?: number,
  ): T {
    return this.transaction(() => {
      const before = this.get(type, id);
      const after = type.schema.parse({ ...before, ...changes });
      const changed = (Object.keys(type.columns) as (keyof T)[]).filter(
        (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
      );
      if (changed.length === 0) return before;
      if (base !== undefined && base !== before.revision) {
        const both = overlapping(
          changed.map(String),
          this.#changedSince(type, before, base, actor),
        );
        if (both.length > 0) {
          const fields = [...new Set(both.map(fieldLabel))].join(', ');
          throw new AppError(
            'conflict',
            `Someone else changed this ${type.label} at the same time: ${fields}. Nothing was replaced.`,
          );
        }
      }
      return this.#write(type, after, 'update', changed.map(String), actor);
    });
  }

  /** Fields that others changed after a revision. All of them if the log does not say. */
  #changedSince<T extends RecordMeta>(
    type: RecordType<T>,
    record: T,
    base: number,
    actor: Actor,
  ): string[] {
    const rows = this.#db
      .prepare(
        `SELECT changed_fields AS fields, changed_by AS by FROM change_log
         WHERE record_id = ? AND revision > ? AND revision <= ?`,
      )
      .all(record.id, base, record.revision) as { fields: string; by: string }[];
    if (base > record.revision || rows.length !== record.revision - base) {
      return Object.keys(type.columns);
    }
    return rows
      .filter(({ by }) => by !== actor.deviceId)
      .flatMap(({ fields }) => JSON.parse(fields) as string[]);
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

  /** Stores someone else's record as it is. It is not our change, so it is not logged. */
  putCopy<T extends RecordMeta>(type: RecordType<T>, copy: T): void {
    this.transaction(() => {
      const record = type.schema.parse(copy);
      const before = this.find(type, record.id);
      // Windows skip what looks older. This happens if the owner went back to a backup.
      if (before && before.revision >= record.revision) this.#announceRemoval(type, before);
      const columns = this.#columns(type);
      const names = columns.map(([, column]) => column);
      const updates = names.filter((name) => name !== 'id').map((n) => `${n} = excluded.${n}`);
      this.#db
        .prepare(
          `INSERT INTO ${type.table} (${names.join(', ')})
           VALUES (${columns.map(([field]) => `@${field}`).join(', ')})
           ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`,
        )
        .run(this.#stored(type, record));
      this.#announce(type, record, before ? 'update' : 'create', 0);
    });
  }

  /** Removes someone else's record completely. */
  deleteCopy<T extends RecordMeta>(type: RecordType<T>, record: T): void {
    this.transaction(() => {
      this.#db.prepare(`DELETE FROM ${type.table} WHERE id = ?`).run(record.id);
      this.#announceRemoval(type, record);
    });
  }

  #announceRemoval<T extends RecordMeta>(type: RecordType<T>, record: T): void {
    const gone = { ...record, revision: record.revision + 1, deletedAt: Date.now() };
    this.#announce(type, gone, 'delete', 0);
  }

  #announce<T extends RecordMeta>(
    recordType: RecordType<T>,
    record: T,
    operation: ChangeOperation,
    seq: number,
  ): void {
    const change = { recordType: recordType.type, operation, seq, record };
    this.#pending.push(change as unknown as RecordChange);
  }

  /** What others share with us can only be changed by its owner. */
  #requireOwn<T extends RecordMeta>(type: RecordType<T>, record: T): void {
    const projectId = type.projectId(record);
    const host =
      projectId === null
        ? 'hostPeerId' in record && record.hostPeerId
        : this.#db.prepare('SELECT host_peer_id FROM projects WHERE id = ?').pluck().get(projectId);
    if (host) {
      throw new AppError(
        'not_allowed',
        'This belongs to someone else. Only its owner’s computer can change it.',
      );
    }
  }

  #write<T extends RecordMeta>(
    type: RecordType<T>,
    record: T,
    operation: ChangeOperation,
    changedFields: string[],
    actor: Actor,
  ): T {
    this.#requireOwn(type, this.get(type, record.id, true));
    this.#requireOwn(type, record);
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
    this.#db
      .prepare(`UPDATE ${type.table} SET ${assignments} WHERE id = @id`)
      .run(this.#stored(type, next));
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
           (record_type, record_id, project_id, operation, revision, changed_fields, changed_by,
            changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        type.type,
        record.id,
        type.projectId(record),
        operation,
        record.revision,
        JSON.stringify(changedFields),
        record.updatedBy,
        record.updatedAt,
      );
    this.#announce(type, record, operation, Number(lastInsertRowid));
  }

  #read<T extends RecordMeta>(type: RecordType<T>, row: unknown): T {
    const values = { ...(row as Record<keyof T, unknown>) };
    for (const field of type.json ?? []) values[field] = JSON.parse(String(values[field]));
    for (const field of type.booleans ?? []) values[field] = values[field] === 1;
    return type.schema.parse(values);
  }

  #stored<T extends RecordMeta>(type: RecordType<T>, record: T): Record<string, unknown> {
    const values: Record<keyof T, unknown> = { ...record };
    for (const field of type.json ?? []) values[field] = JSON.stringify(values[field]);
    for (const field of type.booleans ?? []) values[field] = values[field] ? 1 : 0;
    return values;
  }

  #columns<T extends RecordMeta>(type: RecordType<T>): [string, string][] {
    return Object.entries({ ...metaColumns, ...type.columns });
  }

  #select<T extends RecordMeta>(type: RecordType<T>): string {
    const columns = this.#columns(type).map(([field, column]) => `${column} AS "${field}"`);
    return `SELECT ${columns.join(', ')} FROM ${type.table}`;
  }
}
