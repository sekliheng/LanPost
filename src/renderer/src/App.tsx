import { Tooltip } from 'radix-ui';
import { useEffect, useState } from 'react';
import { APP_NAME } from '../../shared/app.ts';
import { IconRail } from './components/IconRail.tsx';
import { NoticeArea } from './components/Notice.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TabArea } from './components/TabArea.tsx';
import { Button } from './components/ui.tsx';
import { WorkspaceNameDialog } from './components/WorkspaceNameDialog.tsx';
import { followActiveTab, openSettings, openWorkspace } from './lib/actions.ts';
import { api, messageOf } from './lib/api.ts';
import { loadData, useData, useReady } from './stores/data.ts';
import { useUi } from './stores/ui.ts';

async function startUp(): Promise<void> {
  await loadData();
  const ready = useData.getState().ready;
  const { workspaces, settings } = ready ?? { workspaces: [], settings: undefined };
  const current = workspaces.find((w) => w.id === settings?.activeWorkspaceId) ?? workspaces[0];
  followActiveTab();
  if (current) openWorkspace(current.id);
}

// Outside React, so it runs once even when development mode renders twice.
let starting: Promise<void> | undefined;

export function App() {
  const isReady = useData((s) => s.ready !== undefined);
  const [error, setError] = useState<string>();

  useEffect(() => {
    document.title = APP_NAME;
    starting ??= startUp();
    starting.catch((cause: unknown) => setError(messageOf(cause)));
  }, []);

  if (error) {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3">
        <p>Your data could not be loaded. {error}</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
  }
  if (!isReady) {
    return (
      <div role="status" className="flex h-full items-center justify-center text-muted">
        Loading…
      </div>
    );
  }
  return (
    <Tooltip.Provider delayDuration={400}>
      <Shell />
    </Tooltip.Provider>
  );
}

function Shell() {
  const isMac = useReady((s) => s.info.platform === 'darwin');

  useEffect(
    () =>
      api.onEvent((event) => {
        if (event.type !== 'menu') return;
        const { activeTabId, closeTab, setNaming } = useUi.getState();
        if (event.command === 'open-settings') openSettings();
        if (event.command === 'new-workspace') setNaming('new');
        if (event.command === 'close-tab') {
          if (activeTabId === undefined) window.close();
          else closeTab(activeTabId);
        }
      }),
    [],
  );

  return (
    <div className="flex h-full flex-col">
      {/* Windows draws its own title bar. On macOS this holds the window buttons. */}
      {isMac && (
        <header className="drag flex h-9 shrink-0 items-center justify-center border-b border-line bg-panel font-medium text-muted">
          {APP_NAME}
        </header>
      )}
      <div className="flex min-h-0 flex-1">
        <IconRail />
        <Sidebar />
        <TabArea />
      </div>
      <StatusBar />
      <NoticeArea />
      <WorkspaceNameDialog />
    </div>
  );
}
