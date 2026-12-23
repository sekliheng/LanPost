import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  historyDetailSchema,
  historyEntrySchema,
  type HistoryEntry,
} from '../../shared/history.ts';
import type { RequestContent } from '../../shared/requests.ts';
import type { Db } from '../db/database.ts';
import { AppError } from './errors.ts';
import type { EventBus } from './events.ts';
import type { Actor } from './recordStore.ts';

const ENTRIES_KEPT = 5000;
const ENTRIES_LISTED = 500;

const columns = `id, workspace_id AS workspaceId, request_id AS requestId, created_at AS sentAt,
  type, method, url, status, error, duration_ms AS durationMs, size_bytes AS sizeBytes`;

/** What was sent from this computer. Never shared. */
export class HistoryService {
  readonly #db: Db;
  readonly #events: EventBus;

  constructor(db: Db, events: EventBus) {
    this.#db = db;
    this.#events = events;
  }

  add(entry: Omit<HistoryEntry, 'id'>, request: RequestContent, actor: Actor): void {
    this.#db.transaction(() => {
      this.#db
        .prepare(
          `INSERT INTO history (id, created_at, updated_at, updated_by, revision, workspace_id,
             request_id, type, method, url, status, error, duration_ms, size_bytes, request)
           VALUES (@id, @sentAt, @sentAt, @by, 1, @workspaceId,
             @requestId, @type, @method, @url, @status, @error, @durationMs, @sizeBytes, @request)`,
        )
        .run({
          ...entry,
          id: randomUUID(),
          by: actor.deviceId,
          request: JSON.stringify(request),
        });
      this.#db
        .prepare(
          `DELETE FROM history WHERE id IN (
             SELECT id FROM history WHERE workspace_id = ?
             ORDER BY created_at DESC LIMIT -1 OFFSET ${ENTRIES_KEPT})`,
        )
        .run(entry.workspaceId);
    })();
    this.#changed(entry.workspaceId);
  }

  /** The newest entries whose URL or method contains `search`. */
  list(workspaceId: string, search: string): HistoryEntry[] {
    const pattern = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;
    return this.#db
      .prepare(
        `SELECT ${columns} FROM history
         WHERE workspace_id = ? AND (method || ' ' || url) LIKE ? ESCAPE '\\'
         ORDER BY created_at DESC, rowid DESC LIMIT ${ENTRIES_LISTED}`,
      )
      .all(workspaceId, pattern)
      .map((row) => historyEntrySchema.parse(row));
  }

  get(id: string): z.infer<typeof historyDetailSchema> {
    const row = this.#db.prepare(`SELECT ${columns}, request FROM history WHERE id = ?`).get(id) as
      { request: string } | undefined;
    if (!row) throw new AppError('not_found', 'This history entry no longer exists.');
    return historyDetailSchema.parse({ ...row, request: JSON.parse(row.request) });
  }

  delete(id: string): void {
    const row = this.#db
      .prepare('DELETE FROM history WHERE id = ? RETURNING workspace_id AS workspaceId')
      .get(id) as { workspaceId: string } | undefined;
    if (row) this.#changed(row.workspaceId);
  }

  clear(workspaceId: string): void {
    this.#db.prepare('DELETE FROM history WHERE workspace_id = ?').run(workspaceId);
    this.#changed(workspaceId);
  }

  #changed(workspaceId: string): void {
    this.#events.emit({ type: 'history', workspaceId });
  }
}
