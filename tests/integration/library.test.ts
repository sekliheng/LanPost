import { describe, expect, it } from 'vitest';
import type { AppEvent } from '../../src/shared/ipc.ts';
import type { RecordRef } from '../../src/shared/records.ts';
import { emptyRequest, newRow } from '../../src/shared/requests.ts';
import { createServices } from '../../src/main/services/index.ts';
import { fakeEncryptor, temporaryDatabase } from './helpers.ts';

/** Shop > [Users > [List, Deep > [Leaf]], Health], and an example under List. */
function setUp() {
  const db = temporaryDatabase();
  const services = createServices(db, fakeEncryptor);
  const { library, localActor: me } = services;
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  const shop = library.createProject(workspaceId, 'Shop', me);
  const users = library.createFolder(shop.id, null, 'Users', me);
  const add = (name: string, folderId: string | null) =>
    library.createRequest({ projectId: shop.id, folderId }, name, emptyRequest(), me);
  const list = add('List', users.id);
  const deep = library.createFolder(shop.id, users.id, 'Deep', me);
  const leaf = add('Leaf', deep.id);
  const health = add('Health', null);
  const response = { status: 200, statusText: 'OK', headers: [['A', '1'] as [string, string]] };
  const example = library.createExample(
    list.id,
    'Two users',
    emptyRequest(),
    { ...response, body: Buffer.from([0, 255, 7]) },
    me,
  );

  /** The tree as text, such as "Shop[Users[List{Two users} Deep[Leaf]] Health]". */
  const tree = () => {
    const all = library.getAll();
    const children = (projectId: string, folderId: string | null): string =>
      [
        ...all.folders.filter((f) => f.projectId === projectId && f.parentId === folderId),
        ...all.requests.filter((r) => r.projectId === projectId && r.folderId === folderId),
      ]
        .sort((a, b) => a.position - b.position)
        .map((item) => {
          if ('parentId' in item) return `${item.name}[${children(projectId, item.id)}]`;
          const examples = all.examples.filter((e) => e.requestId === item.id);
          return item.name + examples.map((e) => `{${e.name}}`).join('');
        })
        .join(' ');
    return all.projects.map((p) => `${p.name}[${children(p.id, null)}]`).join(' ');
  };
  const events: AppEvent[] = [];
  services.events.subscribe((event) => events.push(event));
  return {
    db,
    ...services,
    me,
    workspaceId,
    shop,
    users,
    list,
    deep,
    leaf,
    health,
    example,
    tree,
    events,
  };
}
const ref = (type: RecordRef['type'], { id }: { id: string }): RecordRef => ({ type, id });
const whole = 'Shop[Users[List{Two users} Deep[Leaf]] Health]';

describe('the project tree', () => {
  it('deletes and restores an item with everything in it, as one change', () => {
    const { library, me, users, tree, events } = setUp();
    expect(tree()).toBe(whole);
    const deleted = library.delete(ref('folder', users), me);
    expect(tree()).toBe('Shop[Health]');
    expect(deleted).toHaveLength(5);
    expect(events).toHaveLength(1);
    library.restore(deleted, me);
    expect(tree()).toBe(whole);
  });

  it('restores nothing when the parent is gone', () => {
    const { library, me, deep, shop, tree } = setUp();
    const inner = library.delete(ref('folder', deep), me);
    library.delete(ref('project', shop), me);
    expect(() => library.restore(inner, me)).toThrow(/cannot be restored/);
    expect(tree()).toBe('');
  });

  it('duplicates everything, next to the original and independent of it', () => {
    const { library, me, users, shop, list, tree } = setUp();
    const copy = library.duplicate(ref('folder', users), me);
    expect(tree()).toBe(
      'Shop[Users[List{Two users} Deep[Leaf]] Users copy[List{Two users} Deep[Leaf]] Health]',
    );
    const copied = library.getAll().requests.find((r) => r.folderId === copy.id);
    library.updateRequest(copied?.id ?? '', { url: 'changed' }, me);
    expect(library.getAll().requests.find((r) => r.id === list.id)?.url).toBe('');
    const copiedExample = library.getAll().examples.find((e) => e.requestId === copied?.id);
    expect([...library.getExampleBody(copiedExample?.id ?? '')]).toEqual([0, 255, 7]);

    library.delete(copy, me);
    library.duplicate(ref('project', shop), me);
    expect(tree()).toBe(`${whole} ${whole.replace('Shop', 'Shop copy')}`);
  });

  it('moves items within and between parents', () => {
    const { library, me, users, health, leaf, deep, shop, tree } = setUp();
    library.move(ref('request', health), ref('project', shop), users.id, me);
    expect(tree()).toBe('Shop[Health Users[List{Two users} Deep[Leaf]]]');
    library.move(ref('request', health), ref('folder', deep), leaf.id, me);
    expect(tree()).toBe('Shop[Users[List{Two users} Deep[Health Leaf]]]');
    library.move(ref('folder', deep), ref('project', shop), null, me);
    expect(tree()).toBe('Shop[Users[List{Two users}] Deep[Health Leaf]]');
  });

  it('takes the contents along to another project', () => {
    const { library, me, users, workspaceId, tree } = setUp();
    const other = library.createProject(workspaceId, 'Other', me);
    library.move(ref('folder', users), ref('project', other), null, me);
    expect(tree()).toBe('Shop[Health] Other[Users[List{Two users} Deep[Leaf]]]');
  });

  it('refuses moves that make no sense', () => {
    const { library, me, users, deep, shop, list, health, example, tree } = setUp();
    expect(() => library.move(ref('folder', users), ref('folder', deep), null, me)).toThrow(
      /itself/,
    );
    expect(() => library.move(ref('project', shop), ref('folder', deep), null, me)).toThrow();
    expect(() => library.move(ref('request', health), ref('request', list), null, me)).toThrow();
    expect(() => library.move(ref('example', example), ref('request', health), null, me)).toThrow();
    expect(tree()).toBe(whole);
  });

  it('keeps the order after hundreds of moves to the same gap', () => {
    const { library, me, shop, users, health, tree } = setUp();
    for (let i = 0; i < 150; i++) {
      const [moving, before] = i % 2 ? [users, health] : [health, users];
      const type = moving === users ? 'folder' : 'request';
      library.move(ref(type, moving), ref('project', shop), before.id, me);
    }
    expect(tree()).toBe(whole);
  });

  it('hides the projects of a deleted workspace until it is restored', () => {
    const { workspaces, workspaceId, me, tree } = setUp();
    workspaces.create('Second', me);
    workspaces.delete(workspaceId, me);
    expect(tree()).toBe('');
    workspaces.restore(workspaceId, me);
    expect(tree()).toBe(whole);
  });
});

describe('requests', () => {
  it('log only the fields that changed, under their project', () => {
    const { db, library, me, list, shop } = setUp();
    const headers = [newRow('A', '1')];
    const updated = library.updateRequest(list.id, { url: 'http://h', headers, method: 'GET' }, me);
    expect(updated).toMatchObject({ revision: 2, headers });
    const log = db
      .prepare(
        'SELECT changed_fields AS fields, project_id AS project FROM change_log WHERE record_id = ? AND revision = 2',
      )
      .get(list.id);
    expect(log).toEqual({ fields: '["url","headers"]', project: shop.id });
  });
});

describe('tabs', () => {
  it('are saved with their drafts, per workspace', () => {
    const { tabs, workspaces, workspaceId, me, list } = setUp();
    const other = workspaces.create('Second', me);
    const draft = { ...emptyRequest(), url: 'http://draft' };
    const saved = {
      tabs: [
        {
          id: crypto.randomUUID(),
          kind: 'request',
          recordId: null,
          projectId: null,
          draft,
          draftBase: null,
          text: null,
          textBase: null,
          draftBaseRevision: null,
        },
        {
          id: crypto.randomUUID(),
          kind: 'request',
          recordId: list.id,
          projectId: null,
          draft,
          draftBase: emptyRequest(),
          text: 'typed',
          textBase: 'before',
          draftBaseRevision: 1,
        },
      ] as const,
      activeTabId: null as string | null,
    };
    const state = { tabs: [...saved.tabs], activeTabId: saved.tabs[1].id };
    tabs.save(workspaceId, state, me);
    expect(tabs.get(workspaceId)).toEqual(state);
    expect(tabs.get(other.id)).toEqual({ tabs: [], activeTabId: null });

    const [first, second] = saved.tabs;
    const swapped = { tabs: [second, first], activeTabId: first.id };
    tabs.save(workspaceId, swapped, me);
    expect(tabs.get(workspaceId)).toEqual(swapped);
  });
});

describe('passwords in settings', () => {
  it('are encrypted, and only setSecret decides whether one exists', async () => {
    const { db, settings } = setUp();
    const { proxy } = settings.get();
    expect(settings.update({ proxy: { ...proxy, hasPassword: true } }).proxy.hasPassword).toBe(
      false,
    );
    expect((await settings.setSecret({ kind: 'proxy' }, 'hunter2')).proxy.hasPassword).toBe(true);
    expect(await settings.getSecret({ kind: 'proxy' })).toBe('hunter2');
    expect(db.serialize().includes('hunter2')).toBe(false);
    expect((await settings.setSecret({ kind: 'proxy' }, '')).proxy.hasPassword).toBe(false);
    expect(await settings.getSecret({ kind: 'proxy' })).toBeUndefined();
  });

  it('are not saved at all when encryption is unavailable', async () => {
    const db = temporaryDatabase();
    const { settings } = createServices(db, {
      ...fakeEncryptor,
      isAvailable: () => Promise.resolve(false),
    });
    await expect(settings.setSecret({ kind: 'proxy' }, 'hunter2')).rejects.toThrow(/not saved/);
    expect(db.serialize().includes('hunter2')).toBe(false);
  });
});
