import type { Scripts } from '../../shared/transfer/tree.ts';
import type { Db } from '../db/database.ts';

type Table = 'projects' | 'folders' | 'requests';

/** Scripts are only stored for now. They are not in the records, so they are not shared. */
export function readScripts(db: Db, table: Table, id: string): Scripts {
  const columns = 'pre_request_script AS preRequest, test_script AS test';
  return db.prepare(`SELECT ${columns} FROM ${table} WHERE id = ?`).get(id) as Scripts;
}

export function writeScripts(db: Db, table: Table, id: string, scripts: Scripts): void {
  if (scripts.preRequest === '' && scripts.test === '') return;
  db.prepare(`UPDATE ${table} SET pre_request_script = ?, test_script = ? WHERE id = ?`).run(
    scripts.preRequest,
    scripts.test,
    id,
  );
}
