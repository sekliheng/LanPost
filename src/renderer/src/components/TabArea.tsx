import { X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useReady } from '../stores/data.ts';
import { useUi, type Tab } from '../stores/ui.ts';
import { SettingsPage } from './SettingsPage.tsx';
import { WorkspacePage } from './WorkspacePage.tsx';

export function TabArea() {
  const tabs = useUi((s) => s.tabs);
  const activeTabId = useUi((s) => s.activeTabId);
  const openTab = useUi((s) => s.openTab);
  const closeTab = useUi((s) => s.closeTab);

  if (tabs.length === 0) {
    return (
      <main className="flex min-w-0 flex-1 items-center justify-center text-muted">
        Select a workspace on the left to open it.
      </main>
    );
  }

  return (
    <main className="min-w-0 flex-1">
      <Tabs.Root
        value={activeTabId ?? ''}
        onValueChange={(id) => {
          const tab = tabs.find((t) => t.id === id);
          if (tab) openTab(tab);
        }}
        className="flex h-full flex-col"
      >
        <Tabs.List
          aria-label="Open tabs"
          className="flex h-9 shrink-0 overflow-x-auto border-b border-line bg-panel"
        >
          {tabs.map((tab) => (
            <div
              key={tab.id}
              onAuxClick={(event) => event.button === 1 && closeTab(tab.id)}
              className={`flex max-w-52 items-center border-r border-line pr-1.5 ${
                tab.id === activeTabId ? 'bg-canvas' : 'text-muted hover:bg-hover'
              }`}
            >
              <Tabs.Trigger value={tab.id} className="h-full min-w-0 truncate pr-1.5 pl-3">
                <TabTitle tab={tab} />
              </Tabs.Trigger>
              <button
                type="button"
                aria-label="Close tab"
                onClick={() => closeTab(tab.id)}
                className="rounded p-0.5 text-muted hover:bg-hover hover:text-ink"
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </Tabs.List>
        {tabs.map((tab) => (
          <Tabs.Content key={tab.id} value={tab.id} className="min-h-0 flex-1 overflow-y-auto">
            {tab.kind === 'settings' ? <SettingsPage /> : <WorkspacePage id={tab.id} />}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </main>
  );
}

function TabTitle({ tab }: { tab: Tab }) {
  const name = useReady((s) => s.workspaces.find((w) => w.id === tab.id)?.name);
  return tab.kind === 'settings' ? 'Settings' : (name ?? 'Deleted workspace');
}
