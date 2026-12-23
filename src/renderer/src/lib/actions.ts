import type { Workspace } from '../../../shared/records.ts';
import type { Settings } from '../../../shared/settings.ts';
import { useUi } from '../stores/ui.ts';
import { api, messageOf, unwrap } from './api.ts';

const { notify, openTab, closeTab } = useUi.getState();

async function attempt(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    notify({ tone: 'error', message: messageOf(error) });
  }
}

export const updateSettings = (changes: Partial<Settings>) =>
  attempt(async () => void (await unwrap(api.updateSettings(changes))));

export const openWorkspace = (id: string) => openTab({ id, kind: 'workspace' });

/** Keeps the chosen workspace in step with the tab in front, however it got there. */
export const followActiveTab = () =>
  useUi.subscribe(({ tabs, activeTabId }, before) => {
    if (activeTabId === before.activeTabId) return;
    const tab = tabs.find((t) => t.id === activeTabId);
    if (tab?.kind === 'workspace') void updateSettings({ activeWorkspaceId: tab.id });
  });

export const openSettings = () => openTab({ id: 'settings', kind: 'settings' });

export const deleteWorkspace = (workspace: Workspace) =>
  attempt(async () => {
    await unwrap(api.deleteWorkspace({ id: workspace.id }));
    closeTab(workspace.id);
    notify({
      tone: 'info',
      message: `Deleted “${workspace.name}”`,
      action: {
        label: 'Undo',
        run: () =>
          void attempt(async () => {
            await unwrap(api.restoreWorkspace({ id: workspace.id }));
            openWorkspace(workspace.id);
          }),
      },
    });
  });
