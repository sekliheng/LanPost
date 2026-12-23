import { describe, expect, it, vi } from 'vitest';
import type { AppEvent } from '../../src/shared/ipc.ts';
import { defaultSettings } from '../../src/shared/settings.ts';
import { createServices } from '../../src/main/services/index.ts';
import { fakeEncryptor, temporaryDatabase } from './helpers.ts';

function setUp() {
  const db = temporaryDatabase();
  const services = createServices(db, fakeEncryptor);
  const events: AppEvent[] = [];
  services.events.subscribe((event) => events.push(event));
  const log = (id: string) =>
    db
      .prepare(
        `SELECT operation, revision, changed_fields AS fields, changed_by AS by
         FROM change_log WHERE record_id = ? ORDER BY seq`,
      )
      .all(id);
  return { db, ...services, bus: services.events, me: services.localActor, events, log };
}

describe('workspaces', () => {
  it('start with one, which is not created again on the next start', () => {
    const { db, workspaces } = setUp();
    const [first] = workspaces.list();
    expect(first?.name).toBe('My workspace');
    expect(createServices(db, fakeEncryptor).workspaces.list()).toEqual([first]);
  });

  it('record every change with a revision, log entry and event', () => {
    const { workspaces, me, events, log } = setUp();
    const { id } = workspaces.create('Shop', me);
    workspaces.rename(id, 'Store', me);
    workspaces.delete(id, me);
    const restored = workspaces.restore(id, me);

    expect(restored).toMatchObject({ name: 'Store', revision: 4, deletedAt: null });
    const by = me.deviceId;
    expect(log(id)).toEqual([
      { operation: 'create', revision: 1, fields: '["name","description","position"]', by },
      { operation: 'update', revision: 2, fields: '["name"]', by },
      { operation: 'delete', revision: 3, fields: '[]', by },
      { operation: 'restore', revision: 4, fields: '[]', by },
    ]);
    expect(
      events.flatMap((e) => (e.type === 'records' ? e.changes.map((c) => c.operation) : [])),
    ).toEqual(['create', 'update', 'delete', 'restore']);
  });

  it('do nothing when a rename changes nothing', () => {
    const { workspaces, me, events } = setUp();
    const { id } = workspaces.create('Shop', me);
    events.length = 0;
    expect(workspaces.rename(id, 'Shop', me).revision).toBe(1);
    expect(events).toEqual([]);
  });

  it('keep the last one, and report missing ones', () => {
    const { workspaces, me } = setUp();
    const [only] = workspaces.list();
    if (!only) throw new Error('No workspace');
    expect(() => workspaces.delete(only.id, me)).toThrow(/at least one workspace/);

    const { id } = workspaces.create('Shop', me);
    workspaces.delete(id, me);
    expect(() => workspaces.rename(id, 'Store', me)).toThrow(/no longer exists/);
  });
});

describe('the record store', () => {
  it('saves nothing and sends no event if the change log cannot be written', () => {
    const { db, workspaces, me, events } = setUp();
    db.exec(`CREATE TRIGGER fail BEFORE INSERT ON change_log
             BEGIN SELECT raise(ABORT, 'log failed'); END`);
    expect(() => workspaces.create('Shop', me)).toThrow(/log failed/);
    expect(workspaces.list()).toHaveLength(1);
    expect(events).toEqual([]);

    db.exec('DROP TRIGGER fail');
    workspaces.create('Shop', me);
    expect(events).toHaveLength(1);
  });

  it('keeps a saved change even if a listener fails', () => {
    const { workspaces, events: received, ...services } = setUp();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    services.bus.subscribe(() => {
      throw new Error('listener failed');
    });
    expect(workspaces.create('Shop', services.me).name).toBe('Shop');
    expect(workspaces.list()).toHaveLength(2);
    expect(received).toHaveLength(1);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
});

describe('settings', () => {
  it('are saved, and one bad value does not lose the rest', () => {
    const { db, settings, workspaces } = setUp();
    expect(settings.get()).toEqual(defaultSettings);
    const id = workspaces.list()[0]?.id ?? '';
    settings.update({ theme: 'dark', activeWorkspaceId: id });
    db.exec(`UPDATE settings SET value = json_set(value, '$.theme', 'purple')`);
    expect(settings.get()).toEqual({ ...defaultSettings, activeWorkspaceId: id });
  });
});
