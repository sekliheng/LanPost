import { randomUUID } from 'node:crypto';
import type { Db } from '../db/database.ts';

/** This computer's ID, created the first time the app runs. */
export function getDeviceId(db: Db): string {
  db.prepare('INSERT OR IGNORE INTO device (singleton, id, created_at) VALUES (1, ?, ?)').run(
    randomUUID(),
    Date.now(),
  );
  return (db.prepare('SELECT id FROM device').get() as { id: string }).id;
}
