import { create } from 'zustand';

export type Tab = { id: string; kind: 'workspace' } | { id: 'settings'; kind: 'settings' };

export interface Notice {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
}

interface UiState {
  tabs: Tab[];
  activeTabId: string | undefined;
  notice: Notice | undefined;
  /** 'new', or the ID of the workspace being renamed. */
  naming: string | undefined;
  openTab: (tab: Tab) => void;
  closeTab: (id: string) => void;
  notify: (notice: Omit<Notice, 'id'>) => void;
  dismiss: () => void;
  setNaming: (naming: string | undefined) => void;
}

let nextNotice = 1;

export const useUi = create<UiState>((set) => ({
  tabs: [],
  activeTabId: undefined,
  notice: undefined,
  naming: undefined,
  openTab: (tab) =>
    set(({ tabs }) => ({
      tabs: tabs.some((t) => t.id === tab.id) ? tabs : [...tabs, tab],
      activeTabId: tab.id,
    })),
  closeTab: (id) =>
    set(({ tabs, activeTabId }) => {
      const index = tabs.findIndex((t) => t.id === id);
      if (index < 0) return {};
      const rest = tabs.filter((t) => t.id !== id);
      const neighbour = rest[Math.min(index, rest.length - 1)]?.id;
      return { tabs: rest, activeTabId: activeTabId === id ? neighbour : activeTabId };
    }),
  notify: (notice) => set({ notice: { ...notice, id: nextNotice++ } }),
  dismiss: () => set({ notice: undefined }),
  setNaming: (naming) => set({ naming }),
}));
