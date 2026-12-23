import type { RecordRef } from '../../../shared/records.ts';
import { badgeOf } from '../../../shared/requests.ts';
import { inOrder, type Records } from '../stores/data.ts';

export interface TreeItem {
  id: string;
  /** A group only holds what others share with us. */
  type: RecordRef['type'] | 'group';
  name: string;
  /** Method or type of a request, or status of an example. */
  badge: string;
  /** The project it is in, or the document itself if we have it without its project. */
  rootId: string;
  /** The person who shares it with us, or null if it is ours. */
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
  records: Pick<Records, 'projects' | 'folders' | 'requests' | 'examples' | 'documents'>,
  workspaceId: string,
): TreeItem[] {
  const inside = groupBy(
    [...records.folders.values(), ...records.requests.values()],
    (item) => ('parentId' in item ? item.parentId : item.folderId) ?? item.projectId,
  );
  const examples = groupBy(records.examples.values(), (example) => example.requestId);

  const documents = groupBy(records.documents.values(), (d) => d.projectId ?? '');
  const documentItem = (
    { id, name }: { id: string; name: string },
    place: Pick<TreeItem, 'rootId' | 'hostPeerId'>,
  ): TreeItem => ({ id, type: 'document', name, badge: '', ...place, children: null });

  const childrenOf = (id: string, place: Pick<TreeItem, 'rootId' | 'hostPeerId'>): TreeItem[] =>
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
      return { id: item.id, type: 'request', name, badge: badgeOf(item), ...place, children };
    });

  const shown = inOrder(
    [...records.projects.values()].filter((p) => p.workspaceId === workspaceId),
  ).map(({ id, name, hostPeerId }): TreeItem => {
    const place = { rootId: id, hostPeerId };
    const pages = inOrder(documents.get(id) ?? []).map((d) => documentItem(d, place));
    const children = [...pages, ...childrenOf(id, place)];
    return { id, type: 'project', name, badge: '', ...place, children };
  });
  const own = shown.filter((project) => project.hostPeerId === null);
  const alone = inOrder(documents.get('') ?? []).filter((d) => d.workspaceId === workspaceId);
  const shared = [
    ...shown.filter((project) => project.hostPeerId !== null),
    ...alone.map((d) => documentItem(d, { rootId: d.id, hostPeerId: d.hostPeerId })),
  ];
  if (shared.length === 0) return own;
  const group: TreeItem = {
    ...{ id: SHARED_GROUP, type: 'group', name: 'Shared with me', badge: '' },
    ...{ rootId: '', hostPeerId: null, children: shared },
  };
  return [...own, group];
}

/** Documents come first and have an order of their own. */
export const isSameKind = (a: TreeItem, b: TreeItem) =>
  (a.type === 'document') === (b.type === 'document') && b.type !== 'group';

/** Where an item may be dropped. Main checks this again. */
export function canDrop(
  item: TreeItem,
  parent: TreeItem | null,
  isEditable: (item: TreeItem) => boolean,
): boolean {
  if (item.type === 'group' || !isEditable(item) || (parent && !isEditable(parent))) return false;
  if (item.type === 'project') return parent === null && item.hostPeerId === null;
  if (!parent) return false;
  // Something shared stays with its owner. A copy can go anywhere.
  const isForeign = item.hostPeerId !== null || parent.hostPeerId !== null;
  if (isForeign && item.rootId !== parent.rootId) return false;
  if (item.type === 'example') return parent.children?.some(({ id }) => id === item.id) ?? false;
  if (item.type === 'document') return parent.type === 'project';
  return parent.type === 'project' || parent.type === 'folder';
}

export interface MoveTarget {
  type: 'project' | 'folder';
  id: string;
  name: string;
  depth: number;
}

/** Every other place an item can be moved to. A folder cannot go inside itself. */
export function listTargets(
  tree: readonly TreeItem[],
  itemId: string,
  isEditable: (item: TreeItem) => boolean,
): { item: RecordRef | undefined; targets: MoveTarget[] } {
  const find = (items: readonly TreeItem[], parent?: TreeItem): [TreeItem, string?] | undefined => {
    for (const item of items) {
      if (item.id === itemId) return [item, parent?.id];
      const found = find(item.children ?? [], item);
      if (found) return found;
    }
    return undefined;
  };
  const [item, parentId] = find(tree) ?? [];
  if (!item || item.type === 'group') return { item: undefined, targets: [] };
  const visit = (items: readonly TreeItem[], depth: number): MoveTarget[] =>
    items.flatMap((place) => {
      if (place.id === itemId) return [];
      const { id, name, type } = place;
      const isPlace = type === 'project' || type === 'folder';
      const isTarget = isPlace && id !== parentId && canDrop(item, place, isEditable);
      return [
        ...(isTarget ? [{ type, id, name, depth }] : []),
        ...visit(place.children ?? [], isPlace ? depth + 1 : depth),
      ];
    });
  return { item: { type: item.type, id: item.id }, targets: visit(tree, 0) };
}

export interface RunRow {
  type: 'folder' | 'request';
  id: string;
  name: string;
  /** Empty for a folder. */
  method: string;
  depth: number;
  /** Itself, or every request inside a folder. */
  requestIds: string[];
}

/** What is in a project or folder, in the order the runner sends it. */
export function listBelow(records: Pick<Records, 'folders' | 'requests'>, id: string): RunRow[] {
  const inside = groupBy(
    [...records.folders.values(), ...records.requests.values()],
    (item) => ('parentId' in item ? item.parentId : item.folderId) ?? item.projectId,
  );
  const visit = (parent: string, depth: number): RunRow[] =>
    inOrder(inside.get(parent) ?? []).flatMap((item): RunRow[] => {
      const { id, name } = item;
      if (!('parentId' in item)) {
        return [{ type: 'request', id, name, method: badgeOf(item), depth, requestIds: [id] }];
      }
      const below = visit(id, depth + 1);
      const requestIds = below.filter((row) => row.type === 'request').map((row) => row.id);
      return [{ type: 'folder', id, name, method: '', depth, requestIds }, ...below];
    });
  return visit(id, 0);
}
