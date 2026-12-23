import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { RecordChange, RequestRecord, Workspace } from '../../../shared/records.ts';
import { emptyRequest } from '../../../shared/requests.ts';
import type { TreeItem } from '../lib/tree.ts';
import type { Records } from './data.ts';

const meta = (id: string, revision = 1) => ({
  id,
  revision,
  name: `${id}${revision}`,
  description: '',
  position: 1,
  createdAt: 1,
  updatedAt: revision,
  updatedBy: 'd',
  deletedAt: null,
});
const noScripts = { preRequestScript: '', testScript: '' };
const change = (record: Workspace): RecordChange => ({
  recordType: 'workspace',
  operation: 'update',
  seq: 1,
  record,
});
const empty: Records = {
  workspaces: new Map(),
  projects: new Map(),
  folders: new Map(),
  requests: new Map(),
  examples: new Map(),
  documents: new Map(),
  environments: new Map(),
  variables: new Map(),
};

let data: typeof import('./data.ts');
let tabs: typeof import('./tabs.ts');
let trees: typeof import('../lib/tree.ts');
beforeAll(async () => {
  vi.stubGlobal('window', {});
  data = await import('./data.ts');
  tabs = await import('./tabs.ts');
  trees = await import('../lib/tree.ts');
});

describe('applyChanges', () => {
  it('adds, replaces and removes, and touches only what changed', () => {
    const added = data.applyChanges(empty, [change(meta('a')), change(meta('b'))]);
    expect(Object.keys(added)).toEqual(['workspaces']);
    const records = { ...empty, ...added };
    const next = data.applyChanges(records, [
      change(meta('a', 2)),
      change({ ...meta('b', 2), deletedAt: 5 }),
    ]);
    expect([...(next.workspaces?.values() ?? [])].map((w) => w.name)).toEqual(['a2']);
  });

  it('ignores an event older than what is shown', () => {
    const records = { ...empty, workspaces: new Map([['a', meta('a', 3)]]) };
    const next = data.applyChanges(records, [change(meta('a', 2))]);
    expect(next.workspaces?.get('a')?.revision).toBe(3);
  });
});

const request = (more: Partial<RequestRecord> = {}): RequestRecord => ({
  ...meta('r'),
  ...emptyRequest(),
  projectId: 'p',
  folderId: null,
  ...more,
});

describe('tabs', () => {
  it('are unsaved only while they differ from the record', () => {
    const record = request({ url: 'one', revision: 4 });
    const tab = tabs.newTab({ recordId: 'r' });
    const edited = tabs.withEdit(tab, record, { url: 'two' });
    expect(tabs.isUnsaved(edited)).toBe(true);
    expect(edited.draftBaseRevision).toBe(4);
    const undone = tabs.withEdit(edited, record, { url: 'one' });
    expect(undone.draft).toBeNull();
    expect(tabs.isUnsaved(tabs.newTab({ draft: emptyRequest() }))).toBe(false);
  });

  it('take in what others saved, and keep both versions of a conflict', () => {
    const before = request({ url: 'one', revision: 1 });
    const tab = tabs.withEdit(tabs.newTab({ recordId: 'r' }), before, { url: 'mine' });
    const merged = tabs.withLatest(tab, request({ url: 'one', method: 'PUT', revision: 2 }));
    expect(merged.draft).toMatchObject({ url: 'mine', method: 'PUT' });
    expect(merged.draftBaseRevision).toBe(2);

    const theirs = request({ url: 'theirs', method: 'PUT', revision: 3 });
    const both = tabs.withLatest(merged, theirs);
    expect(both.draft?.url).toBe('mine');
    expect(tabs.conflictsOf(both, theirs)).toEqual(['url']);
    // Coming to the same result is no conflict.
    expect(tabs.isUnsaved(tabs.withLatest(both, request({ url: 'mine', method: 'PUT' })))).toBe(
      false,
    );
  });

  it('do the same for documents', () => {
    const page = (content: string, revision: number) => ({
      ...meta('d', revision),
      ...{ projectId: 'p', workspaceId: null, hostPeerId: null, content },
    });
    const tab = tabs.withText(
      tabs.newTab({ kind: 'document', recordId: 'd' }),
      page('one', 1),
      'mine',
    );
    expect(tabs.isUnsaved(tab)).toBe(true);
    expect(tabs.conflictsOf(tab, page('one', 2))).toEqual([]);
    const both = tabs.withLatest(tab, page('theirs', 2));
    expect(both.text).toBe('mine');
    expect(tabs.conflictsOf(both, page('theirs', 2))).toEqual(['content']);
    expect(tabs.isUnsaved(tabs.withText(both, page('theirs', 2), 'one'))).toBe(false);
  });

  it('bring a neighbour forward when the active one closes', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => tabs.newTab({ id }));
    tabs.useTabs.setState({ tabs: list, activeTabId: 'b' });
    tabs.removeTabs(['b', 'c']);
    expect(tabs.useTabs.getState().activeTabId).toBe('d');
    tabs.removeTabs(['d']);
    expect(tabs.useTabs.getState().activeTabId).toBe('a');
    tabs.removeTabs(['a']);
    expect(tabs.useTabs.getState().activeTabId).toBeNull();
  });
});

describe('the tree', () => {
  it('nests folders, requests and examples in order', () => {
    const records: Records = {
      ...empty,
      projects: new Map([
        [
          'p',
          {
            ...meta('p'),
            ...noScripts,
            workspaceId: 'w',
            hostPeerId: null,
            auth: { type: 'none' },
          },
        ],
      ]),
      folders: new Map([
        [
          'f',
          {
            ...meta('f'),
            ...noScripts,
            position: 2,
            projectId: 'p',
            parentId: null,
            auth: { type: 'none' },
          },
        ],
      ]),
      requests: new Map([
        ['r', request()],
        ['s', request({ id: 's', folderId: 'f' })],
      ]),
    };
    const [project] = trees.buildTree(records, 'w');
    expect(project?.children?.map((c) => [c.type, c.children?.length])).toEqual([
      ['request', undefined],
      ['folder', 1],
    ]);
    expect(trees.buildTree(records, 'other')).toEqual([]);
    expect(trees.listBelow(records, 'p').map((r) => [r.id, r.depth, r.requestIds])).toEqual([
      ['r', 0, ['r']],
      ['f', 0, ['s']],
      ['s', 1, ['s']],
    ]);

    const [leaf, folder] = project?.children ?? [];
    if (!project || !leaf || !folder) throw new Error('Missing items');
    const canDrop = (item: TreeItem, parent: TreeItem | null, isEditable = true) =>
      trees.canDrop(item, parent, () => isEditable);
    expect(canDrop(leaf, folder)).toBe(true);
    expect(canDrop(folder, leaf)).toBe(false);
    expect(canDrop(leaf, null)).toBe(false);
    expect(canDrop(project, null)).toBe(true);
    expect(canDrop(leaf, folder, false)).toBe(false);
  });

  it('puts documents first, and shared ones apart', () => {
    const page = (id: string, projectId: string | null) => ({
      ...meta(id),
      ...{ projectId, content: '' },
      ...(projectId === null
        ? { workspaceId: 'w', hostPeerId: 'h' }
        : { workspaceId: null, hostPeerId: null }),
    });
    const project = (id: string, hostPeerId: string | null) => ({
      ...meta(id),
      ...noScripts,
      ...{ workspaceId: 'w', hostPeerId, auth: { type: 'none' } as const },
    });
    const [own, group] = trees.buildTree(
      {
        ...empty,
        projects: new Map([
          ['p', project('p', null)],
          ['q', project('q', 'h')],
        ]),
        requests: new Map([['r', request()]]),
        documents: new Map([
          ['d', page('d', 'p')],
          ['e', page('e', null)],
        ]),
      },
      'w',
    );
    expect(own?.children?.map(({ type }) => type)).toEqual(['document', 'request']);
    expect(group?.children?.map(({ id, rootId }) => [id, rootId])).toEqual([
      ['q', 'q'],
      ['e', 'e'],
    ]);
    const [document, leaf] = own?.children ?? [];
    const shared = group?.children?.[0];
    if (!own || !document || !leaf || !shared) throw new Error('Missing items');
    expect(trees.canDrop(document, own, () => true)).toBe(true);
    expect(trees.canDrop(leaf, shared, () => true)).toBe(false);
  });
});
