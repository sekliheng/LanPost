import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { openDatabase, type Db } from '../../src/main/db/database.ts';

export function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'lanpost-test-'));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

export function temporaryDatabase(folder = temporaryFolder()): Db {
  const db = openDatabase(folder);
  onTestFinished(() => void db.close());
  return db;
}
