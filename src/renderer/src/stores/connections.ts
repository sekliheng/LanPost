import { create } from 'zustand';
import {
  isOpenPhase,
  type ConnectionStatus,
  type LogEntry,
} from '../../../shared/realtime/connection.ts';
import type { Payload } from '../../../shared/realtime/request.ts';
import { api, unwrap } from '../lib/api.ts';
import { useTabs } from './tabs.ts';

export interface ConnectionView {
  status: ConnectionStatus;
  /** Sorted by `seq`. The messages themselves stay in main. */
  entries: readonly LogEntry[];
  dropped: number;
}

/** The connections and logs of the open tabs. */
export const useConnections = create<Readonly<Record<string, ConnectionView>>>(() => ({}));

/** What is typed in the composer of each tab. */
export const useComposers = create<Readonly<Record<string, Payload>>>(() => ({}));

export const emptyPayload: Payload = { format: 'json', text: '' };
export const composed = (tabId: string): Payload => useComposers.getState()[tabId] ?? emptyPayload;
export const compose = (tabId: string, payload: Payload) =>
  useComposers.setState({ [tabId]: payload });

export const isOpen = (tabId: string): boolean => {
  const status = useConnections.getState()[tabId]?.status;
  return status !== undefined && isOpenPhase(status.phase);
};
/** Tabs whose connection would be cut off by closing them. */
export const openConnections = (): string[] =>
  Object.keys(useConnections.getState()).filter(isOpen);

const without = <T>(all: Readonly<Record<string, T>>, tabId: string) =>
  Object.fromEntries(Object.entries(all).filter(([id]) => id !== tabId));

/** Entries after the ones we have, without what main has removed. */
function append(
  known: readonly LogEntry[],
  added: readonly LogEntry[],
  firstSeq: number,
): readonly LogEntry[] {
  const last = known.at(-1)?.seq ?? 0;
  const isTrimmed = (known[0]?.seq ?? firstSeq) < firstSeq;
  if (added.length === 0 && !isTrimmed) return known;
  const kept = isTrimmed ? known.filter(({ seq }) => seq >= firstSeq) : known;
  return [...kept, ...added.filter(({ seq }) => seq > last)];
}

export async function followConnections(): Promise<void> {
  api.onEvent((event) => {
    if (event.type !== 'connection') return;
    const { tabId, status, added, firstSeq, dropped } = event;
    // The last words of a connection whose tab is closed.
    if (!useTabs.getState().tabs.some((tab) => tab.id === tabId)) return;
    const known = useConnections.getState()[tabId]?.entries ?? [];
    useConnections.setState({
      [tabId]: { status, entries: append(known, added, firstSeq), dropped },
    });
  });
  // A connection belongs to its tab, and ends with it.
  useTabs.subscribe(({ tabs }, before) => {
    if (tabs === before.tabs) return;
    const open = new Set(tabs.map((tab) => tab.id));
    for (const { id } of before.tabs) {
      if (open.has(id)) continue;
      useComposers.setState((all) => without(all, id), true);
      if (!useConnections.getState()[id]) continue;
      useConnections.setState((all) => without(all, id), true);
      void api.releaseConnection({ tabId: id });
    }
  });
  // Connections go on while the window is loaded again.
  const { tabs } = useTabs.getState();
  for (const { tabId, status, entries, dropped } of await unwrap(api.listConnections())) {
    if (!tabs.some((tab) => tab.id === tabId)) {
      void api.releaseConnection({ tabId });
      continue;
    }
    const newer = useConnections.getState()[tabId]?.entries ?? [];
    const last = entries.at(-1)?.seq ?? 0;
    useConnections.setState({
      [tabId]: {
        ...{ status, dropped },
        entries: [...entries, ...newer.filter(({ seq }) => seq > last)],
      },
    });
  }
}
