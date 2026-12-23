import { create } from 'zustand';
import type { SendResult } from '../../../shared/http.ts';
import {
  changedFields,
  contentOf,
  emptyRequest,
  typeOf,
  type RequestContent,
} from '../../../shared/requests.ts';
import { rebase } from '../../../shared/merge.ts';
import type { SavedTabs, Tab } from '../../../shared/tabs.ts';
import type { DocumentRecord, RequestRecord } from '../../../shared/records.ts';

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

/** A tab without unsaved edits. */
export const saved = {
  draft: null,
  draftBase: null,
  text: null,
  textBase: null,
  draftBaseRevision: null,
} satisfies Partial<Tab>;

export const newTab = (tab: Partial<Tab>): Tab => ({
  id: crypto.randomUUID(),
  kind: 'request',
  recordId: null,
  projectId: null,
  ...saved,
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

export const replaceTab = (next: Tab) =>
  useTabs.setState(({ tabs }) => ({ tabs: tabs.map((tab) => (tab.id === next.id ? next : tab)) }));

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
    return { ...tab, ...saved };
  }
  const draftBase = tab.draftBase ?? (record ? contentOf(record) : null);
  return {
    ...tab,
    ...{ draft, draftBase, draftBaseRevision: tab.draftBaseRevision ?? record?.revision ?? null },
  };
}

/** The same for the text of a document. */
export function withText(tab: Tab, record: DocumentRecord | undefined, text: string): Tab {
  if (record && (record.content === text || tab.textBase === text)) return { ...tab, ...saved };
  return {
    ...tab,
    text,
    textBase: tab.textBase ?? record?.content ?? null,
    draftBaseRevision: tab.draftBaseRevision ?? record?.revision ?? null,
  };
}

/**
 * Brings unsaved edits up to date after the record changed. Where both changed the same thing,
 * the edits and their base stay, so the conflict can be found again at any time.
 */
export function withLatest(tab: Tab, record: RequestRecord | DocumentRecord): Tab {
  if ('content' in record) {
    if (tab.text === null) return tab;
    if (tab.text === record.content || tab.text === tab.textBase) return { ...tab, ...saved };
    const isConflict = tab.textBase !== null && tab.textBase !== record.content;
    if (isConflict) return tab;
    return { ...tab, textBase: record.content, draftBaseRevision: record.revision };
  }
  if (tab.draft === null) return tab;
  const now = contentOf(record);
  const { draft, base, conflicts } = rebase(tab.draftBase ?? now, tab.draft, now);
  if (changedFields(now, draft).length === 0) return { ...tab, ...saved };
  const draftBaseRevision = conflicts.length > 0 ? tab.draftBaseRevision : record.revision;
  return { ...tab, draft, draftBase: base, draftBaseRevision };
}

/** Parts of a request, or the text of a document, that someone else has changed as well. */
export function conflictsOf(
  tab: Tab,
  record: RequestRecord | DocumentRecord | undefined,
): readonly string[] {
  if (!record) return [];
  if ('content' in record) {
    const isChanged = tab.text !== null && tab.textBase !== null;
    return isChanged && tab.textBase !== record.content && tab.text !== record.content
      ? ['content']
      : [];
  }
  if (!tab.draft || !tab.draftBase) return [];
  return rebase(tab.draftBase, tab.draft, contentOf(record)).conflicts;
}

export const isUnsaved = ({ draft, text, recordId }: Tab): boolean =>
  text !== null ||
  (draft !== null &&
    (recordId !== null || changedFields(emptyRequest(typeOf(draft)), draft).length > 0));

export const setResponse = (tabId: string, response: ResponseState) =>
  useTabs.setState(({ responses, tabs }) =>
    // The tab may have been closed while the request was running.
    tabs.some((tab) => tab.id === tabId) ? { responses: { ...responses, [tabId]: response } } : {},
  );

export const savedTabs = ({ tabs, activeTabId }: TabsState): SavedTabs => ({
  tabs: [...tabs],
  activeTabId,
});
