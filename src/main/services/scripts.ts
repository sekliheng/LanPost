import type { RecordRef } from '../../shared/records.ts';
import type { ScriptKind, ScriptToApprove } from '../../shared/scripts.ts';
import { sha256, type Db } from '../db/database.ts';

/** One script that applies to a request. */
export interface ScriptInPlace {
  /** Null for a request that is not saved. */
  item: RecordRef | null;
  name: string;
  kind: ScriptKind;
  source: string;
  /** What is saved, which differs while the user edits. */
  saved: string;
}

/**
 * Remembers where scripts came from, by their text. One that someone else wrote only runs after
 * the user has allowed exactly that text.
 */
export class ScriptTrust {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Written on this computer. Changing someone's script does not make the rest of it ours. */
  addOwn(source: string, before: string): void {
    const basis = before === source ? undefined : this.#find(before);
    if (basis?.status === 'foreign') this.#add(source, 'foreign', basis.author);
    else this.#add(source, 'own', null);
  }

  addForeign(source: string, author: string | null): void {
    this.#add(source, 'foreign', author);
  }

  approve(sources: readonly string[]): void {
    const save = this.#db.prepare(
      `INSERT INTO script_trust (hash, status, created_at) VALUES (?, 'approved', ?)
       ON CONFLICT (hash) DO UPDATE SET status = 'approved' WHERE status = 'foreign'`,
    );
    this.#db.transaction(() => {
      for (const source of sources) if (source !== '') save.run(sha256(source), Date.now());
    })();
  }

  /** The scripts that may not run yet. */
  toApprove(scripts: readonly ScriptInPlace[]): ScriptToApprove[] {
    return scripts.flatMap(({ item, name, kind, source, saved }) => {
      const known = this.#find(source);
      // An unknown text was just typed here. One that is saved should be known, so be careful.
      const reason = known ?? (source === saved ? foreign : this.#find(saved));
      if (source.trim() === '' || reason?.status !== 'foreign') return [];
      const previous = item && this.#lastRun(item.id, kind);
      return [{ item, name, kind, source, previous, author: reason.author }];
    });
  }

  /** Remembers what ran, so that a later change can be shown next to it. */
  noteRun(scripts: readonly ScriptInPlace[]): void {
    const save = this.#db.prepare(
      `INSERT INTO script_runs (item_id, kind, source) VALUES (?, ?, ?)
       ON CONFLICT (item_id, kind) DO UPDATE SET source = excluded.source
       WHERE source <> excluded.source`,
    );
    this.#db.transaction(() => {
      for (const { item, kind, source } of scripts) if (item) save.run(item.id, kind, source);
    })();
  }

  #lastRun(itemId: string, kind: ScriptKind): string | null {
    const query = 'SELECT source FROM script_runs WHERE item_id = ? AND kind = ?';
    return (this.#db.prepare(query).pluck().get(itemId, kind) as string | undefined) ?? null;
  }

  #find(source: string) {
    const query = 'SELECT status, author FROM script_trust WHERE hash = ?';
    return this.#db.prepare(query).get(sha256(source)) as
      { status: 'own' | 'foreign' | 'approved'; author: string | null } | undefined;
  }

  #add(source: string, status: 'own' | 'foreign', author: string | null): void {
    if (source === '') return;
    this.#db
      .prepare(
        `INSERT INTO script_trust (hash, status, author, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(sha256(source), status, author, Date.now());
  }
}

const foreign = { status: 'foreign', author: null } as const;
