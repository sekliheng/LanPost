import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { openDatabase, type Db } from '../../src/main/db/database.ts';
import type { Encryptor } from '../../src/main/services/localValues.ts';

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

/** Stands in for the operating system's encryption. */
export const fakeEncryptor: Encryptor = {
  isAvailable: () => Promise.resolve(true),
  encrypt: (text) => Promise.resolve(Buffer.from(Buffer.from(text).map((byte) => byte ^ 0x5a))),
  decrypt: (data) => Promise.resolve(Buffer.from(data.map((byte) => byte ^ 0x5a)).toString()),
};
