import { createContext, useContext } from 'react';
import { findInRequest, findInScripts, hasSecretText } from '../../../shared/findSecrets.ts';
import type { LanPeer, LanState } from '../../../shared/lan.ts';
import type { RecordRef } from '../../../shared/records.ts';
import { contentOf, type RequestContent } from '../../../shared/requests.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { getReady, useReady, type Ready } from '../stores/data.ts';
import { openDialog } from '../stores/ui.ts';

/** What this user may do with the item that the fields inside show. */
export type ItemAccess = 'own' | 'edit' | 'view';
export const ItemAccessContext = createContext<ItemAccess>('own');
export const useItemAccess = () => useContext(ItemAccessContext);

/** The person who shares a project or document with us, or null if it is our own. */
export const hostOf = (rootId: string | null | undefined, ready = getReady()): string | null =>
  (ready.projects.get(rootId ?? '') ?? ready.documents.get(rootId ?? ''))?.hostPeerId ?? null;

/** What others share can only be changed while its owner is there to receive it. */
export function accessTo(rootId: string | null | undefined, ready = getReady()): ItemAccess {
  if (hostOf(rootId, ready) === null) return 'own';
  const role = ready.lan.access.find((access) => access.rootId === rootId)?.role;
  return role === 'editor' ? 'edit' : 'view';
}
export const canEdit = (rootId: string | null | undefined, ready = getReady()) =>
  accessTo(rootId, ready) !== 'view';

export const useAccess = (rootId: string | null | undefined) =>
  useReady((s) => accessTo(rootId, s));
export const useCanEdit = (rootId: string | null | undefined) => useAccess(rootId) !== 'view';

/** The project an item is in, or the document itself if we have it without its project. */
export function rootOfItem({ type, id }: RecordRef, ready = getReady()): string | undefined {
  const { folders, requests, examples, documents, environments, variables } = ready;
  switch (type) {
    case 'project':
      return id;
    case 'folder':
      return folders.get(id)?.projectId;
    case 'request':
      return requests.get(id)?.projectId;
    case 'example':
      return requests.get(examples.get(id)?.requestId ?? '')?.projectId;
    case 'document': {
      const document = documents.get(id);
      return document && (document.projectId ?? id);
    }
    case 'environment':
      return environments.get(id)?.projectId;
    case 'variable': {
      const variable = variables.get(id);
      return variable?.projectId ?? environments.get(variable?.environmentId ?? '')?.projectId;
    }
  }
}

/** The project or document that a tab shows a saved item of. */
export function rootOfOpenItem({ kind, recordId }: Tab, ready = getReady()): string | undefined {
  if (recordId === null) return undefined;
  if (kind === 'settings' || kind === 'cookies' || kind === 'globals' || kind === 'network') {
    return undefined;
  }
  if (kind === 'runner') {
    const type = ready.projects.has(recordId) ? 'project' : 'folder';
    return ready[`${type}s`].has(recordId) ? rootOfItem({ type, id: recordId }, ready) : undefined;
  }
  if (kind === 'activity' || kind === 'docs') {
    return ready.projects.has(recordId) || ready.documents.has(recordId) ? recordId : undefined;
  }
  return rootOfItem({ type: kind, id: recordId }, ready);
}

export const nameOfRoot = (rootId: string, { projects, documents }: Ready = getReady()): string =>
  (projects.get(rootId) ?? documents.get(rootId))?.name ?? 'A deleted item';

/** The name of whoever made a change, as far as we know them. */
export function personName(deviceId: string, { lan }: Ready = getReady()): string {
  if (deviceId === lan.device.id) return 'You';
  const online = lan.presence.flatMap(({ people }) => people);
  return (
    lan.peers.find(({ id }) => id === deviceId)?.name ??
    online.find((person) => person.deviceId === deviceId)?.name ??
    'Someone else'
  );
}

export interface HostInfo {
  name: string;
  isOnline: boolean;
}

export function hostInfo({ peers }: LanState, peerId: string): HostInfo {
  const peer = peers.find(({ id }) => id === peerId);
  return {
    name: peer?.name ?? 'someone else',
    isOnline: peer?.link?.status === 'connected',
  };
}

export function useHost(rootId: string | null | undefined): HostInfo | undefined {
  const peerId = useReady((s) => hostOf(rootId, s));
  const lan = useReady((s) => s.lan);
  return peerId === null ? undefined : hostInfo(lan, peerId);
}

/** Whether we share one of our own projects or documents. */
export const isSharedByUs = (rootId: string | null | undefined, { lan }: Ready = getReady()) =>
  lan.shares.some((share) => share.rootId === rootId);

/** Whether other people can see what is in this project or document. */
export const isShared = (rootId: string | null | undefined, ready = getReady()) =>
  isSharedByUs(rootId, ready) || hostOf(rootId, ready) !== null;
export const useIsShared = (rootId: string | null | undefined) =>
  useReady((s) => isShared(rootId, s));

/** Asks first if saving to something shared would show others what looks like a secret. */
export function confirmSecrets(
  rootIds: readonly (string | undefined)[],
  places: readonly string[],
  run: () => void,
): void {
  if (places.length === 0 || !rootIds.some((id) => isShared(id))) return run();
  openDialog({
    kind: 'confirm',
    title: 'Share what looks like a secret?',
    message: `This is shared, and these places look like they hold a secret: ${places.join(', ')}. Everyone with access will see it. To keep a value private, put it in a secret variable or in the auth settings.`,
    confirm: 'Save and share',
    run,
  });
}

export const newPlaces = (before: RequestContent | undefined, after: RequestContent): string[] => {
  const placesIn = (content: RequestContent) => [
    ...findInRequest(content),
    ...findInScripts(content),
  ];
  const known = new Set<string>(before ? placesIn(before) : []);
  return placesIn(after).filter((place) => !known.has(place));
};

/** Likely secrets in an item and everything inside it. */
export function placesInside(item: RecordRef): string[] {
  const { folders, requests, documents } = getReady();
  if (item.type === 'request') {
    const request = requests.get(item.id);
    return request ? newPlaces(undefined, contentOf(request)) : [];
  }
  if (item.type === 'document') {
    return hasSecretText(documents.get(item.id)?.content ?? '') ? ['Text'] : [];
  }
  if (item.type !== 'folder') return [];
  const inside: RecordRef[] = [
    ...[...folders.values()]
      .filter((folder) => folder.parentId === item.id)
      .map(({ id }) => ({ type: 'folder', id }) as const),
    ...[...requests.values()]
      .filter((request) => request.folderId === item.id)
      .map(({ id }) => ({ type: 'request', id }) as const),
  ];
  const folder = folders.get(item.id);
  return [...new Set([...(folder ? findInScripts(folder) : []), ...inside.flatMap(placesInside)])];
}

export function describePeer(peer: LanPeer): string {
  if (peer.isOnline || peer.link?.status === 'connected') return 'Online';
  if (peer.link?.status === 'connecting') return 'Connecting…';
  if (peer.link?.status === 'blocked') return 'Blocked';
  if (peer.lastSeenAt === null) return 'Offline';
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `Offline, last seen ${format.format(peer.lastSeenAt)}`;
}
