import { create } from 'zustand';
import type { SendResult } from '../../../shared/http.ts';
import {
  changedFields,
  contentOf,
  emptyRequest,
  type RequestContent,
} from '../../../shared/requests.ts';
import type { SavedTabs, Tab } from '../../../shared/tabs.ts';
import type { RequestRecord } from '../../../shared/records.ts';

export type ResponseState =
  | { status: 'sending'; sendId: string; startedAt: number }
  /** `request` is what was sent, which can differ from what is in the editor now. */
  | { status: 'done'; result: SendResult; request: RequestContent };

interface TabsState {
  workspaceId: string | undefined;
  tabs: readonly Tab[];
  activeTabId: string | null;
  responses: Readonly<Record<string, ResponseState>>;
}

export const useTabs = create<TabsState>(() => ({
  workspaceId: undefined,
  tabs: [],
  activeTabId: null,
  responses: {},
}));

export const newTab = (tab: Partial<Tab>): Tab => ({
  id: crypto.randomUUID(),
  kind: 'request',
  recordId: null,
  projectId: null,
  draft: null,
  draftBaseRevision: null,
  ...tab,
});

export const getTab = (id: string) => useTabs.getState().tabs.find((tab) => tab.id === id);

export const activateTab = (activeTabId: string) => useTabs.setState({ activeTabId });

/** Opens a tab, or goes to it if the same record is already open. */
export function openTab(tab: Tab): void {
  const same = useTabs
    .getState()
    .tabs.find((t) => t.kind === tab.kind && t.recordId === tab.recordId && t.recordId !== null);
  const isSingle = tab.recordId === null && tab.kind !== 'request';
  const single = isSingle && useTabs.getState().tabs.find((t) => t.kind === tab.kind);
  const open = same ?? single;
  if (open) activateTab(open.id);
  else useTabs.setState(({ tabs }) => ({ tabs: [...tabs, tab], activeTabId: tab.id }));
}

export function removeTabs(ids: readonly string[]): void {
  useTabs.setState(({ tabs, activeTabId, responses }) => {
    const rest = tabs.filter((tab) => !ids.includes(tab.id));
    const kept = Object.entries(responses).filter(([id]) => !ids.includes(id));
    const next = { tabs: rest, responses: Object.fromEntries(kept) };
    if (activeTabId === null || !ids.includes(activeTabId)) return next;
    // The nearest tab that stays comes forward, the one on the right first.
    const index = tabs.findIndex((tab) => tab.id === activeTabId);
    const neighbour =
      tabs.slice(index).find((tab) => rest.includes(tab)) ??
      tabs.slice(0, index).findLast((tab) => rest.includes(tab));
    return { ...next, activeTabId: neighbour?.id ?? null };
  });
}

export const updateTab = (id: string, changes: Partial<Tab>) =>
  useTabs.setState(({ tabs }) => ({
    tabs: tabs.map((tab) => (tab.id === id ? { ...tab, ...changes } : tab)),
  }));

/** What the editor shows: unsaved edits if there are any, else the saved request. */
export const tabContent = (tab: Tab, record: RequestRecord | undefined): RequestContent =>
  tab.draft ?? (record ? contentOf(record) : emptyRequest());

/** The tab with an edit applied. Undoing every change by hand clears the unsaved mark. */
export function withEdit(
  tab: Tab,
  record: RequestRecord | undefined,
  changes: Partial<RequestContent>,
): Tab {
  const draft = { ...tabContent(tab, record), ...changes };
  if (record && changedFields(contentOf(record), draft).length === 0) {
    return { ...tab, draft: null, draftBaseRevision: null };
  }
  return { ...tab, draft, draftBaseRevision: tab.draftBaseRevision ?? record?.revision ?? null };
}

export const isUnsaved = (tab: Tab): boolean =>
  tab.draft !== null &&
  (tab.recordId !== null || changedFields(emptyRequest(), tab.draft).length > 0);

export const setResponse = (tabId: string, response: ResponseState) =>
  useTabs.setState(({ responses, tabs }) =>
    // The tab may have been closed while the request was running.
    tabs.some((tab) => tab.id === tabId) ? { responses: { ...responses, [tabId]: response } } : {},
  );

export const savedTabs = ({ tabs, activeTabId }: TabsState): SavedTabs => ({
  tabs: [...tabs],
  activeTabId,
});
