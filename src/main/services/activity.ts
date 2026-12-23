import type { ActivityEntry } from '../../shared/activity.ts';
import { recordRefSchema, type RecordRef } from '../../shared/records.ts';
import { fieldLabel } from '../../shared/merge.ts';
import type { Db } from '../db/database.ts';

interface Row {
  seq: number;
  type: string;
  id: string;
  operation: 'create' | 'update' | 'delete' | 'restore';
  fields: string;
  by: string;
  at: number;
}

const places = new Set(['position', 'projectId', 'folderId', 'parentId']);
const actions = { create: 'created', delete: 'deleted', restore: 'restored' } as const;

/** What an item is called now, if it is still in the project. */
const nameQueries: Record<RecordRef['type'], string> = {
  project: 'SELECT name FROM projects WHERE id = @id AND id = @rootId',
  folder: 'SELECT name FROM folders WHERE id = @id AND project_id = @rootId',
  request: 'SELECT name FROM requests WHERE id = @id AND project_id = @rootId',
  document: 'SELECT name FROM documents WHERE id = @id AND (project_id = @rootId OR id = @rootId)',
  environment: 'SELECT name FROM environments WHERE id = @id AND project_id = @rootId',
  variable: 'SELECT key FROM variables WHERE id = @id AND project_id = @rootId',
  example: `SELECT e.name FROM examples e JOIN requests r ON r.id = e.request_id
            WHERE e.id = @id AND r.project_id = @rootId`,
};

/** Who changed what and when, read from the change log. */
export class ActivityService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** The newest changes in a project, or to a single document. */
  list(
    rootId: string,
    since: number,
    nameOf: (deviceId: string) => string | null,
    limit = 200,
  ): ActivityEntry[] {
    const rows = this.#db
      .prepare(
        `SELECT seq, record_type AS type, record_id AS id, operation, changed_fields AS fields,
           changed_by AS by, changed_at AS at
         FROM change_log WHERE (project_id = @rootId OR record_id = @rootId) AND changed_at >= @since
         ORDER BY seq DESC LIMIT 2000`,
      )
      .all({ rootId, since }) as Row[];
    const entries: ActivityEntry[] = [];
    for (const row of rows) {
      const item = recordRefSchema.safeParse({ type: row.type, id: row.id });
      if (!item.success) continue;
      const changed = JSON.parse(row.fields) as string[];
      const isMove = changed.every((field) => places.has(field));
      const action =
        row.operation === 'update' ? (isMove ? 'moved' : 'changed') : actions[row.operation];
      const fields =
        action === 'changed'
          ? [...new Set(changed.filter((field) => !places.has(field)).map(fieldLabel))]
          : [];
      const last = entries.at(-1);
      if (last?.by.deviceId === row.by && last.action === action) {
        // One action can write many records. The first one written is what it was about.
        if (action !== 'changed' && last.at - row.at < 1_000) {
          const isSame = last.item.id === row.id;
          last.others += isSame ? 0 : 1;
          last.item = item.data;
          continue;
        }
        if (action === 'changed' && last.item.id === row.id && last.at - row.at < 60_000) {
          last.fields = [...new Set([...fields, ...last.fields])];
          continue;
        }
      }
      if (entries.length === limit) break;
      const by = { deviceId: row.by, name: nameOf(row.by) };
      entries.push({
        ...{ id: row.seq, at: row.at, by, action, item: item.data },
        ...{ name: null, fields, others: 0 },
      });
    }
    return entries.map((entry) => {
      const { type, id } = entry.item;
      const name = this.#db.prepare(nameQueries[type]).pluck().get({ id, rootId });
      return { ...entry, name: typeof name === 'string' ? name : null };
    });
  }
}
