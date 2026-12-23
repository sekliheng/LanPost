import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { migrations as allMigrations, type Migration } from './migrations.ts';

export type Db = Database.Database;

const FILE_NAME = 'data.sqlite';
const BACKUPS_TO_KEEP = 5;

export class DatabaseDamagedError extends Error {
  override name = 'DatabaseDamagedError';
}

export class DatabaseTooNewError extends Error {
  override name = 'DatabaseTooNewError';
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const backupFolder = (folder: string) => join(folder, 'backups');

/** Opens the database in `folder`, checks it, and brings it up to the current version. */
export function openDatabase(folder: string, migrations = allMigrations): Db {
  mkdirSync(folder, { recursive: true });
  let db: Db | undefined;
  try {
    db = new Database(join(folder, FILE_NAME));
    db.pragma('journal_mode = WAL');
    // Overwrites deleted data, so a value that became secret does not linger in the file.
    db.pragma('secure_delete = ON');
    // FULL also protects the last saved change against power loss, not only app crashes.
    db.pragma('synchronous = FULL');
    db.pragma('busy_timeout = 5000');
    // Used by a migration.
    db.function('sha256', { deterministic: true }, (text) => sha256(String(text)));
    const check = db.pragma('quick_check(1)', { simple: true });
    if (check !== 'ok') throw new DatabaseDamagedError(String(check));
    migrate(db, folder, migrations);
    db.pragma('foreign_keys = ON');
    return db;
  } catch (error) {
    db?.close();
    if (isCorruption(error)) throw new DatabaseDamagedError((error as Error).message);
    throw error;
  }
}

function isCorruption(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^SQLITE_(CORRUPT|NOTADB)/.test(code);
}

function migrate(db: Db, folder: string, migrations: readonly Migration[]): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  const latest = migrations.at(-1)?.version ?? 0;
  if (current > latest) {
    throw new DatabaseTooNewError(
      `This data was saved by a newer version of the app (data version ${current}, supported ${latest}).`,
    );
  }
  const pending = migrations.filter((m) => m.version > current);
  if (pending.length === 0) return;
  if (current > 0) backUp(db, folder, current);

  // Table rebuilds in future migrations need this off; it cannot change inside a transaction.
  db.pragma('foreign_keys = OFF');
  for (const migration of pending) {
    db.transaction(() => {
      db.exec(migration.sql);
      const broken = db.pragma('foreign_key_check') as unknown[];
      if (broken.length > 0) {
        throw new Error(`Migration ${migration.version} left broken references.`);
      }
      db.pragma(`user_version = ${migration.version}`);
    })();
  }
}

function backUp(db: Db, folder: string, version: number): void {
  const target = backupFolder(folder);
  mkdirSync(target, { recursive: true });
  // The time comes first so that names sort by age. The random part avoids clashes.
  const name = `${Date.now()}-v${version}-${randomUUID().slice(0, 8)}.sqlite`;
  db.prepare('VACUUM INTO ?').run(join(target, name));
  for (const old of listBackups(folder).slice(BACKUPS_TO_KEEP)) rmSync(old);
}

/** Newest first. */
export function listBackups(folder: string): string[] {
  const target = backupFolder(folder);
  if (!existsSync(target)) return [];
  return readdirSync(target)
    .filter((name) => /^\d+-v\d+-\w+\.sqlite$/.test(name))
    .sort()
    .reverse()
    .map((name) => join(target, name));
}

/** Moves a damaged database aside, never deleting it, and optionally puts a backup in its place. */
export function setDamagedDatabaseAside(folder: string, restoreFrom?: string): string {
  const aside = join(folder, `damaged-${Date.now()}`);
  mkdirSync(aside);
  for (const suffix of ['', '-wal', '-shm']) {
    const file = join(folder, FILE_NAME + suffix);
    if (existsSync(file)) renameSync(file, join(aside, FILE_NAME + suffix));
  }
  if (restoreFrom) copyFileSync(restoreFrom, join(folder, FILE_NAME));
  return aside;
}
