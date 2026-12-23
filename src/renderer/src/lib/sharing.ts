import { createContext, useContext } from 'react';
import { findInRequest } from '../../../shared/findSecrets.ts';
import type { LanPeer, LanState } from '../../../shared/lan.ts';
import type { RecordRef } from '../../../shared/records.ts';
import { contentOf, type RequestContent } from '../../../shared/requests.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { getReady, useReady, type Ready } from '../stores/data.ts';
import { openDialog } from '../stores/ui.ts';

/** Whether the fields inside show an item that belongs to someone else. */
export const SharedItemContext = createContext(false);
export const useIsSharedItem = () => useContext(SharedItemContext);

/** The person who shares a project with us, or null if it is our own. */
export const hostOf = (projectId: string | null | undefined, ready = getReady()): string | null =>
  ready.projects.get(projectId ?? '')?.hostPeerId ?? null;

export function projectOfItem({ type, id }: RecordRef, ready = getReady()): string | undefined {
  const { folders, requests, examples, environments, variables } = ready;
  switch (type) {
    case 'project':
      return id;
    case 'folder':
      return folders.get(id)?.projectId;
    case 'request':
      return requests.get(id)?.projectId;
    case 'example':
      return requests.get(examples.get(id)?.requestId ?? '')?.projectId;
    case 'environment':
      return environments.get(id)?.projectId;
    case 'variable': {
      const variable = variables.get(id);
      return variable?.projectId ?? environments.get(variable?.environmentId ?? '')?.projectId;
    }
  }
}

/** The project a tab shows a saved item of. */
export function projectOfOpenItem({ kind, recordId }: Tab, ready = getReady()): string | undefined {
  if (recordId === null) return undefined;
  if (kind === 'settings' || kind === 'cookies' || kind === 'globals' || kind === 'network') {
    return undefined;
  }
  return projectOfItem({ type: kind, id: recordId }, ready);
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

export function useHost(projectId: string | null | undefined): HostInfo | undefined {
  const peerId = useReady((s) => hostOf(projectId, s));
  const lan = useReady((s) => s.lan);
  return peerId === null ? undefined : hostInfo(lan, peerId);
}

/** Whether other people can see one of our projects. */
export const isSharedByUs = (projectId: string | null | undefined, { lan }: Ready = getReady()) =>
  lan.shares.some((share) => share.projectId === projectId);

export const useIsSharedByUs = (projectId: string | null | undefined) =>
  useReady((s) => isSharedByUs(projectId, s));

/** Asks first if saving to a shared project would show others something that looks secret. */
export function confirmSecrets(
  projectId: string | undefined,
  places: readonly string[],
  run: () => void,
): void {
  if (places.length === 0 || !isSharedByUs(projectId)) return run();
  openDialog({
    kind: 'confirm',
    title: 'Share what looks like a secret?',
    message: `This project is shared, and these places look like they hold a secret: ${places.join(', ')}. Everyone with access will see it. To keep a value private, put it in a secret variable or in the auth settings.`,
    confirm: 'Save and share',
    run,
  });
}

export const newPlaces = (before: RequestContent | undefined, after: RequestContent): string[] => {
  const known = new Set(before ? findInRequest(before) : []);
  return findInRequest(after).filter((place) => !known.has(place));
};

/** Likely secrets in an item and everything inside it. */
export function placesInside(item: RecordRef): string[] {
  const { folders, requests } = getReady();
  if (item.type === 'request') {
    const request = requests.get(item.id);
    return request ? findInRequest(contentOf(request)) : [];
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
  return [...new Set(inside.flatMap(placesInside))];
}

export function describePeer(peer: LanPeer): string {
  if (peer.isOnline || peer.link?.status === 'connected') return 'Online';
  if (peer.link?.status === 'connecting') return 'Connecting…';
  if (peer.link?.status === 'blocked') return 'Blocked';
  if (peer.lastSeenAt === null) return 'Offline';
  const format = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `Offline, last seen ${format.format(peer.lastSeenAt)}`;
}
