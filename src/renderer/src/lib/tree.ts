import type { RecordRef } from '../../../shared/records.ts';
import { inOrder, type Records } from '../stores/data.ts';

export interface TreeItem {
  id: string;
  /** A group only holds what others share with us. */
  type: RecordRef['type'] | 'group';
  name: string;
  /** Method of a request, or status of an example. */
  badge: string;
  projectId: string;
  /** The person whose project this is in, or null if it is ours. */
  hostPeerId: string | null;
  /** Null for items that cannot be opened. */
  children: TreeItem[] | null;
}

function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

export const SHARED_GROUP = 'shared-with-me';

/** Builds the sidebar tree of one workspace. */
export function buildTree(
  records: Pick<Records, 'projects' | 'folders' | 'requests' | 'examples'>,
  workspaceId: string,
): TreeItem[] {
  const inside = groupBy(
    [...records.folders.values(), ...records.requests.values()],
    (item) => ('parentId' in item ? item.parentId : item.folderId) ?? item.projectId,
  );
  const examples = groupBy(records.examples.values(), (example) => example.requestId);

  const childrenOf = (id: string, place: Pick<TreeItem, 'projectId' | 'hostPeerId'>): TreeItem[] =>
    inOrder(inside.get(id) ?? []).map((item): TreeItem => {
      const { name } = item;
      if ('parentId' in item) {
        const children = childrenOf(item.id, place);
        return { id: item.id, type: 'folder', name, badge: '', ...place, children };
      }
      const saved = inOrder(examples.get(item.id) ?? []).map((example): TreeItem => ({
        id: example.id,
        type: 'example',
        name: example.name,
        badge: String(example.status),
        ...place,
        children: null,
      }));
      const children = saved.length > 0 ? saved : null;
      return { id: item.id, type: 'request', name, badge: item.method, ...place, children };
    });

  const shown = inOrder(
    [...records.projects.values()].filter((p) => p.workspaceId === workspaceId),
  ).map(({ id, name, hostPeerId }): TreeItem => {
    const place = { projectId: id, hostPeerId };
    return { id, type: 'project', name, badge: '', ...place, children: childrenOf(id, place) };
  });
  const own = shown.filter((project) => project.hostPeerId === null);
  const shared = shown.filter((project) => project.hostPeerId !== null);
  if (shared.length === 0) return own;
  const group: TreeItem = {
    ...{ id: SHARED_GROUP, type: 'group', name: 'Shared with me', badge: '' },
    ...{ projectId: '', hostPeerId: null, children: shared },
  };
  return [...own, group];
}

/** Where an item may be dropped. Main checks this again. */
export function canDrop(item: TreeItem, parent: TreeItem | null): boolean {
  if (item.type === 'group' || item.hostPeerId !== null || (parent?.hostPeerId ?? null) !== null) {
    return false;
  }
  if (item.type === 'project') return parent === null;
  if (item.type === 'example') {
    return parent?.children?.some((child) => child.id === item.id) ?? false;
  }
  return parent?.type === 'project' || parent?.type === 'folder';
}
