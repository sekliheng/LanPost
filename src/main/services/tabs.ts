import { tabSchema, type SavedTabs, type Tab } from '../../shared/tabs.ts';
import type { Db } from '../db/database.ts';
import type { Actor } from './recordStore.ts';

interface TabRow {
  id: string;
  kind: string;
  recordId: string | null;
  projectId: string | null;
  draft: string | null;
  draftBase: string | null;
  text: string | null;
  textBase: string | null;
  draftBaseRevision: number | null;
  isActive: number;
}

/** Remembers open tabs and unsaved edits for each workspace. */
export class TabService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  get(workspaceId: string): SavedTabs {
    const rows = this.#db
      .prepare(
        `SELECT id, kind, record_id AS recordId, project_id AS projectId, draft,
           draft_base AS draftBase, text, text_base AS textBase,
           draft_base_revision AS draftBaseRevision,
           is_active AS isActive
         FROM tabs WHERE workspace_id = ? ORDER BY position`,
      )
      .all(workspaceId) as TabRow[];
    const tabs: Tab[] = [];
    for (const row of rows) {
      const read = (text: string | null): unknown => (text === null ? null : JSON.parse(text));
      const drafts = { draft: read(row.draft), draftBase: read(row.draftBase) };
      const tab = tabSchema.safeParse({ ...row, ...drafts });
      if (tab.success) tabs.push(tab.data);
      else console.error('Skipped a saved tab that could not be read', tab.error);
    }
    const active = rows.find((row) => row.isActive === 1)?.id;
    return { tabs, activeTabId: tabs.find((tab) => tab.id === active)?.id ?? null };
  }

  /** Replaces the saved tabs of a workspace. */
  save(workspaceId: string, { tabs, activeTabId }: SavedTabs, actor: Actor): void {
    this.#db.transaction(() => {
      this.#db
        .prepare(
          `DELETE FROM tabs WHERE workspace_id = ?
             AND id NOT IN (SELECT value FROM json_each(?))`,
        )
        .run(workspaceId, JSON.stringify(tabs.map((tab) => tab.id)));
      const upsert = this.#db.prepare(
        `INSERT INTO tabs (id, created_at, updated_at, updated_by, revision, workspace_id, kind,
           record_id, project_id, position, is_active, draft,
           draft_base, text, text_base, draft_base_revision)
         VALUES (@id, @now, @now, @by, 1, @workspaceId, @kind,
           @recordId, @projectId, @position, @isActive, @draft,
           @draftBase, @text, @textBase, @draftBaseRevision)
         ON CONFLICT (id) DO UPDATE SET
           updated_at = excluded.updated_at, revision = revision + 1, kind = excluded.kind,
           record_id = excluded.record_id, project_id = excluded.project_id, position = excluded.position,
           is_active = excluded.is_active, draft = excluded.draft,
           draft_base = excluded.draft_base, text = excluded.text, text_base = excluded.text_base,
           draft_base_revision = excluded.draft_base_revision
         WHERE (record_id, project_id, position, is_active, draft, draft_base, text, text_base,
             draft_base_revision) IS NOT
           (excluded.record_id, excluded.project_id, excluded.position, excluded.is_active,
            excluded.draft, excluded.draft_base, excluded.text, excluded.text_base,
            excluded.draft_base_revision)`,
      );
      tabs.forEach((tab, position) =>
        upsert.run({
          ...tab,
          draft: tab.draft && JSON.stringify(tab.draft),
          draftBase: tab.draftBase && JSON.stringify(tab.draftBase),
          workspaceId,
          position,
          isActive: tab.id === activeTabId ? 1 : 0,
          now: Date.now(),
          by: actor.deviceId,
        }),
      );
    })();
  }
}
