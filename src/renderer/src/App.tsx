import { Tooltip } from 'radix-ui';
import { useEffect, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { APP_NAME } from '../../shared/app.ts';
import { ConsolePanel } from './components/ConsolePanel.tsx';
import { Dialogs } from './components/Dialogs.tsx';
import { EnvironmentSidebar } from './components/EnvironmentSidebar.tsx';
import { HistorySidebar } from './components/HistorySidebar.tsx';
import { IconRail } from './components/IconRail.tsx';
import { LogoMark } from './components/Logo.tsx';
import { LanDialogs } from './components/LanDialogs.tsx';
import { NoticeArea } from './components/Notice.tsx';
import { ProjectSidebar } from './components/ProjectSidebar.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { separatorStyle, TabArea } from './components/TabArea.tsx';
import { Button } from './components/ui.tsx';
import { followConnections } from './stores/connections.ts';
import { followRuns } from './stores/runs.ts';
import { followTabs, handleShortcut, runCommand, updateSettings } from './lib/actions.ts';
import { api, messageOf } from './lib/api.ts';
import { getReady, loadData, useReady } from './stores/data.ts';
import { notify, useUi } from './stores/ui.ts';

async function startUp(): Promise<void> {
  await loadData();
  await followTabs();
  followRuns();
  await followConnections();
}

// Outside React, so it runs once even when development mode renders twice.
let starting: Promise<void> | undefined;

export function App() {
  const [isReady, setReady] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    document.title = APP_NAME;
    starting ??= startUp();
    starting.then(
      () => setReady(true),
      (cause: unknown) => setError(messageOf(cause)),
    );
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
      <div
        role="status"
        className="flex h-full flex-col items-center justify-center gap-4 text-muted"
      >
        <LogoMark className="h-14" />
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
  const view = useUi((s) => s.sidebarView);
  const isConsoleOpen = useUi((s) => s.isConsoleOpen);
  const [sidebarSize] = useState(() => getReady().settings.sidebarSize);

  useEffect(() => {
    window.addEventListener('keydown', handleShortcut, { capture: true });
    const stop = api.onEvent((event) => {
      if (event.type === 'command') runCommand(event.command);
      if (event.type === 'notice') notify({ tone: event.tone, message: event.message });
    });
    return () => {
      window.removeEventListener('keydown', handleShortcut, { capture: true });
      stop();
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      {/* Windows draws its own title bar. On macOS this holds the window buttons. */}
      {isMac && (
        <header className="drag flex h-9 shrink-0 items-center justify-center gap-2 border-b border-line bg-panel font-medium text-muted">
          <LogoMark className="h-4" />
          {APP_NAME}
        </header>
      )}
      <div className="flex min-h-0 flex-1">
        <IconRail />
        <Group
          orientation="horizontal"
          defaultLayout={{ sidebar: sidebarSize, main: 100 - sidebarSize }}
          onLayoutChanged={({ sidebar }) => {
            if (
              sidebar !== undefined &&
              Math.abs(sidebar - getReady().settings.sidebarSize) > 0.5
            ) {
              updateSettings({ sidebarSize: sidebar });
            }
          }}
          className="min-w-0 flex-1"
        >
          <Panel id="sidebar" minSize={180} maxSize="50%">
            {view === 'projects' && <ProjectSidebar />}
            {view === 'environments' && <EnvironmentSidebar />}
            {view === 'history' && <HistorySidebar />}
          </Panel>
          <Separator className={separatorStyle(true)} />
          <Panel id="main" minSize="40%">
            <Group orientation="vertical">
              <Panel id="tabs" minSize="25%">
                <main className="h-full min-w-0">
                  <TabArea />
                </main>
              </Panel>
              {isConsoleOpen && (
                <>
                  <Separator className={separatorStyle(false)} />
                  <Panel id="console" defaultSize="35%" minSize={80}>
                    <ConsolePanel />
                  </Panel>
                </>
              )}
            </Group>
          </Panel>
        </Group>
      </div>
      <StatusBar />
      <NoticeArea />
      <Dialogs />
      <LanDialogs />
    </div>
  );
}
