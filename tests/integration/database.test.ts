import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  DatabaseDamagedError,
  DatabaseTooNewError,
  listBackups,
  openDatabase,
  setDamagedDatabaseAside,
} from '../../src/main/db/database.ts';
import { migrations } from '../../src/main/db/migrations.ts';
import { createServices } from '../../src/main/services/index.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';

const current = migrations.length;
const addColumn = {
  version: current + 1,
  name: 'more',
  sql: 'ALTER TABLE device ADD COLUMN extra TEXT',
};

describe('migrations', () => {
  it('are numbered 1, 2, 3 and so on', () => {
    expect(migrations.map((m) => m.version)).toEqual(migrations.map((_, i) => i + 1));
  });

  it('give every record the fields that LAN sync needs', () => {
    const db = temporaryDatabase();
    const tables = [
      ...['workspaces', 'projects', 'folders', 'requests', 'examples', 'documents'],
      ...['environments', 'variables', 'history', 'cookies', 'tabs', 'peers', 'shares'],
    ];
    for (const table of tables) {
      const columns = (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
      expect(columns, table).toEqual(
        expect.arrayContaining(['id', 'created_at', 'updated_at', 'updated_by', 'revision']),
      );
    }
  });

  it('back up existing data first, and only when something changes', () => {
    const folder = temporaryFolder();
    openDatabase(folder).close();
    openDatabase(folder).close();
    expect(listBackups(folder)).toHaveLength(0);

    openDatabase(folder, [...migrations, addColumn]).close();
    const [backup] = listBackups(folder);
    const copy = new Database(backup, { readonly: true });
    expect(copy.pragma('user_version', { simple: true })).toBe(current);
    copy.close();
  });

  it('leave the data unchanged when one fails', () => {
    const folder = temporaryFolder();
    openDatabase(folder).close();
    const broken = { ...addColumn, sql: `${addColumn.sql}; SELECT nonsense` };
    expect(() => openDatabase(folder, [...migrations, broken])).toThrow(/nonsense/);

    const db = temporaryDatabase(folder);
    expect(db.pragma('user_version', { simple: true })).toBe(current);
    expect(JSON.stringify(db.pragma('table_info(device)'))).not.toContain('extra');
  });

  it('refuse data from a newer version of the app', () => {
    const folder = temporaryFolder();
    openDatabase(folder, [...migrations, addColumn]).close();
    expect(() => openDatabase(folder)).toThrow(DatabaseTooNewError);
  });
});

it('opens data from version 0.1.0 without losing anything', () => {
  const folder = temporaryFolder();
  copyFileSync(
    join(import.meta.dirname, '../fixtures/data-0.1.0.sqlite'),
    join(folder, 'data.sqlite'),
  );
  const { library, history, tabs, localActor, workspaces } = createServices(
    temporaryDatabase(folder),
    fakeEncryptor,
  );
  // The data as it was is kept beside it.
  const [backup] = listBackups(folder);
  const copy = new Database(backup, { readonly: true });
  expect(copy.pragma('user_version', { simple: true })).toBe(5);
  copy.close();

  const all = library.getAll();
  expect(all.projects).toMatchObject([{ name: 'Shop' }]);
  expect(all.folders).toMatchObject([{ name: 'Orders' }]);
  expect(all.documents).toMatchObject([{ name: 'Read me' }]);
  expect(all.examples).toMatchObject([{ name: 'Created', status: 201 }]);
  const http = { connection: { type: 'http' }, messages: [], listeners: [] };
  const [request] = all.requests;
  expect(request).toMatchObject({
    ...{ name: 'Create order', method: 'POST', url: '{{base}}/orders/:id?page=1', ...http },
    ...{ headers: [{ key: 'X-Team' }], body: { type: 'raw', language: 'json' } },
    auth: { type: 'basic' },
  });
  expect(request?.testScript).not.toBe('');
  expect(all.examples[0]?.request).toMatchObject(http);

  const workspaceId = workspaces.list()[0]?.id ?? '';
  const [entry] = history.list(workspaceId, '');
  expect(entry).toMatchObject({ type: 'http' });
  expect(history.get(entry?.id ?? '').request).toMatchObject(http);
  const [tab] = tabs.get(workspaceId).tabs;
  expect(tab?.draft).toMatchObject({ url: '{{base}}/changed', ...http });
  expect(tab?.draftBase).toMatchObject(http);

  // It can be changed as before.
  const changed = library.updateRequest(request?.id ?? '', { method: 'PUT' }, localActor);
  expect(changed).toMatchObject({ method: 'PUT', revision: (request?.revision ?? 0) + 1 });
});

describe('private data', () => {
  it('cannot store a secret in a synced record', () => {
    const insert = temporaryDatabase().prepare(
      `INSERT INTO variables
         (id, created_at, updated_at, updated_by, revision, scope, key, value, is_secret, position)
       VALUES (?, 1, 1, 'd', 1, 'global', 'token', ?, ?, 1)`,
    );
    expect(() => insert.run('a', 'hunter2', 1)).toThrow(/CHECK/);
    insert.run('b', '', 1);
    insert.run('c', 'visible', 0);
  });

  it('cannot store a local secret as plain text', () => {
    const insert = temporaryDatabase().prepare(
      `INSERT INTO local_values (record_id, field, kind, plain, encrypted, updated_at)
       VALUES ('a', 'value', 'secret', ?, ?, 1)`,
    );
    expect(() => insert.run('hunter2', null)).toThrow(/CHECK/);
    insert.run(null, Buffer.from('encrypted'));
  });
});

describe('damaged data', () => {
  it('is reported, and kept when starting again', () => {
    const folder = temporaryFolder();
    writeFileSync(join(folder, 'data.sqlite'), 'this is not a database'.repeat(500));
    expect(() => openDatabase(folder)).toThrow(DatabaseDamagedError);

    const aside = setDamagedDatabaseAside(folder);
    expect(readFileSync(join(aside, 'data.sqlite'), 'utf8')).toContain('not a database');
    openDatabase(folder).close();
  });

  it('can be replaced by a backup', () => {
    const folder = temporaryFolder();
    const db = openDatabase(folder);
    db.prepare("INSERT INTO settings VALUES ('kept', '1', 1)").run();
    db.close();
    openDatabase(folder, [...migrations, addColumn]).close();
    setDamagedDatabaseAside(folder, listBackups(folder)[0]);

    const restored = temporaryDatabase(folder);
    expect(restored.prepare('SELECT key FROM settings').get()).toEqual({ key: 'kept' });
    expect(readdirSync(folder).some((name) => name.startsWith('damaged-'))).toBe(true);
  });
});

describe('a crash', () => {
  it('does not damage the database or separate a record from its change log', async () => {
    const folder = temporaryFolder();
    const script = fileURLToPath(new URL('./writeForever.ts', import.meta.url));

    for (let round = 0; round < 3; round++) {
      const child = spawn(process.execPath, [script, folder], {
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      const exited = once(child, 'exit');
      let output = '';
      child.stdout.on('data', (data) => (output += String(data)));
      await expect.poll(() => output, { timeout: 15_000 }).toContain('writing');
      await new Promise((resolve) => setTimeout(resolve, 150 + round * 70));
      child.kill('SIGKILL');
      const [code] = (await exited) as [number | null];
      expect(code).not.toBe(0);

      const db = openDatabase(folder);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      const mismatched = db
        .prepare(
          `SELECT w.id FROM workspaces w
           LEFT JOIN change_log c ON c.record_id = w.id
           GROUP BY w.id HAVING count(c.seq) <> w.revision OR max(c.revision) <> w.revision`,
        )
        .all();
      const { writes } = db.prepare('SELECT count(*) AS writes FROM change_log').get() as {
        writes: number;
      };
      db.close();
      expect(mismatched).toEqual([]);
      expect(writes).toBeGreaterThan((round + 1) * 3);
    }
  }, 60_000);
});
