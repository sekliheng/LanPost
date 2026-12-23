import { Plus, X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useEffect, useRef, type ReactNode } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { Tab } from '../../../shared/tabs.ts';
import {
  closeTab,
  newRequestLabel,
  openNew,
  runCommand,
  shortcutText,
  updateSettings,
} from '../lib/actions.ts';
import { requestTypes, typeLabels } from '../../../shared/realtime/request.ts';
import { badgeOf, typeOf } from '../../../shared/requests.ts';
import { getReady, useReady } from '../stores/data.ts';
import { activateTab, isUnsaved, tabContent, useTabs } from '../stores/tabs.ts';
import { ItemAccessContext, nameOfRoot, useAccess } from '../lib/sharing.ts';
import { useVariableSet, projectOfTab, VariablesContext } from '../lib/variables.ts';
import { CookiesPage } from './CookiesPage.tsx';
import { EnvironmentPicker } from './EnvironmentPicker.tsx';
import { EnvironmentPage, FolderPage, GlobalsPage, ProjectPage } from './ItemPages.tsx';
import { ActivityPage } from './ActivityPage.tsx';
import { DocsPage } from './DocsPage.tsx';
import { DocumentTab } from './DocumentTab.tsx';
import { ExampleTab } from './ExampleTab.tsx';
import { SharedStatus } from './SharedStatus.tsx';
import { NetworkPage } from './NetworkPage.tsx';
import { OnlinePeople } from './People.tsx';
import { RequestEditor, UrlBar } from './RequestEditor.tsx';
import { ResponsePane } from './ResponseView.tsx';
import { RunnerPage } from './RunnerPage.tsx';
import { ConnectionBar, TabPhase } from './realtime/ConnectionBar.tsx';
import { ConnectionEditor } from './realtime/ConnectionEditor.tsx';
import { MessageLog } from './realtime/MessageLog.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { Button, Menu, methodColor, shortUrl } from './ui.tsx';

export function TabArea() {
  const tabs = useTabs((s) => s.tabs);
  const activeTabId = useTabs((s) => s.activeTabId);

  if (tabs.length === 0) return <NoTabs />;
  return (
    <Tabs.Root
      value={activeTabId ?? ''}
      onValueChange={activateTab}
      className="flex h-full min-w-0 flex-col"
    >
      <div className="flex h-9 shrink-0 border-b border-line bg-panel">
        <Tabs.List aria-label="Open tabs" className="flex min-w-0 overflow-x-auto">
          {tabs.map((tab) => (
            <TabHandle key={tab.id} tab={tab} isActive={tab.id === activeTabId} />
          ))}
        </Tabs.List>
        <div className="flex items-center px-1.5">
          <Menu
            entries={requestTypes.map((type) => ({
              label: `${typeLabels[type]}${type === 'http' ? ` (${shortcutText('new-tab')})` : ''}`,
              run: () => openNew(type),
            }))}
          >
            <button
              type="button"
              aria-label="New request"
              title="New request"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted hover:bg-raised hover:text-ink"
            >
              <Plus size={15} />
            </button>
          </Menu>
        </div>
        <div className="flex-1" />
        <CurrentPeople />
        <EnvironmentPicker />
      </div>
      {tabs.map((tab) => (
        <Tabs.Content key={tab.id} value={tab.id} className="min-h-0 flex-1 overflow-y-auto">
          {tab.kind === 'settings' && <SettingsPage />}
          {tab.kind === 'cookies' && <CookiesPage />}
          {tab.kind === 'network' && <NetworkPage />}
          {tab.kind === 'globals' && <GlobalsPage />}
          {tab.kind === 'project' && <ProjectPage id={tab.recordId ?? ''} />}
          {tab.kind === 'folder' && <FolderPage id={tab.recordId ?? ''} />}
          {tab.kind === 'environment' && <EnvironmentPage id={tab.recordId ?? ''} />}
          {tab.kind === 'example' && <ExampleTab id={tab.recordId ?? ''} />}
          {tab.kind === 'activity' && <ActivityPage rootId={tab.recordId ?? ''} />}
          {tab.kind === 'docs' && <DocsPage projectId={tab.recordId ?? ''} />}
          {tab.kind === 'runner' && <RunnerPage tabId={tab.id} itemId={tab.recordId ?? ''} />}
          {tab.kind === 'document' && <DocumentTab tab={tab} />}
          {tab.kind === 'request' && <RequestTab tab={tab} />}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}

function CurrentPeople() {
  const tab = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId));
  return tab ? <OnlinePeople rootIds={[projectOfTab(tab), tab.recordId]} /> : null;
}

function NoTabs() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-muted">
      <p>Open a request from the sidebar, or start a new one.</p>
      <div className="flex gap-2">
        {requestTypes.map((type) => (
          <Button
            key={type}
            variant={type === 'http' ? 'primary' : 'secondary'}
            onClick={() => openNew(type)}
          >
            {newRequestLabel(type)}
          </Button>
        ))}
      </div>
      <button
        type="button"
        className="text-xs hover:text-ink"
        onClick={() => runCommand('palette')}
      >
        Press {shortcutText('palette')} to search everything
      </button>
    </div>
  );
}

function TabHandle({ tab, isActive }: { tab: Tab; isActive: boolean }) {
  const record = useReady((s) => s.requests.get(tab.recordId ?? ''));
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isActive) element.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [isActive]);

  const isDirty = isUnsaved(tab);
  const content = tabContent(tab, record);
  const badge = badgeOf(content);
  const requestName =
    record?.name ??
    (tab.recordId ? 'Deleted request' : shortUrl(content.url) || newRequestLabel(typeOf(content)));
  const otherName = useReady((s) => {
    const { kind } = tab;
    if (kind === 'settings') return 'Settings';
    if (kind === 'cookies') return 'Cookies';
    if (kind === 'network') return 'Network';
    if (kind === 'globals') return 'Global variables';
    if (kind === 'runner') {
      const item = s.projects.get(tab.recordId ?? '') ?? s.folders.get(tab.recordId ?? '');
      return `Run ${item?.name ?? 'a deleted item'}`;
    }
    if (kind === 'docs') return `API docs of ${nameOfRoot(tab.recordId ?? '', s)}`;
    if (kind === 'activity') return `Activity in ${nameOfRoot(tab.recordId ?? '', s)}`;
    return kind === 'request'
      ? ''
      : (s[`${kind}s`].get(tab.recordId ?? '')?.name ?? `Deleted ${kind}`);
  });
  const name = tab.kind === 'request' ? requestName : otherName;
  return (
    <div
      ref={element}
      onAuxClick={(event) => event.button === 1 && closeTab(tab.id)}
      className={`group flex max-w-52 min-w-24 items-center border-r border-line pr-1.5 ${
        isActive ? 'bg-canvas shadow-[inset_0_2px_0_var(--brand)]' : 'text-muted hover:bg-raised'
      }`}
    >
      <Tabs.Trigger
        value={tab.id}
        title={name}
        aria-keyshortcuts="Delete"
        onKeyDown={(event) => {
          if (event.key !== 'Delete') return;
          const list = event.currentTarget.closest('[role=tablist]');
          closeTab(tab.id);
          // The focus stays in the list, unless a dialog asks about unsaved changes.
          setTimeout(() => list?.querySelector<HTMLElement>('[aria-selected=true]')?.focus());
        }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 pr-1.5 pl-3"
      >
        {tab.kind === 'request' && (
          <span className={`shrink-0 text-[10px] font-bold ${methodColor(badge)}`}>{badge}</span>
        )}
        <TabPhase tabId={tab.id} />
        <span className="truncate">{name}</span>
        {isDirty && <span className="sr-only">, not saved</span>}
      </Tabs.Trigger>
      {/* A tab list may only hold tabs. By keyboard, Delete closes the tab that has the focus. */}
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        title={`Close ${name}`}
        onClick={() => closeTab(tab.id)}
        className="flex size-4.5 shrink-0 items-center justify-center rounded text-muted hover:bg-raised hover:text-ink"
      >
        {isDirty && (
          <span aria-hidden className="size-2 rounded-full bg-muted group-hover:hidden" />
        )}
        <X size={13} className={isDirty ? 'hidden group-hover:block' : ''} />
      </button>
    </div>
  );
}

function RequestTab({ tab }: { tab: Tab }) {
  const record = useReady((s) => s.requests.get(tab.recordId ?? ''));
  const response = useTabs((s) => s.responses[tab.id]);
  const content = tabContent(tab, record);
  const variables = useVariableSet(projectOfTab(tab));
  const access = useAccess(record?.projectId);
  const isCopy = record !== undefined && access === 'view';
  const saving = { canSave: !record || isCopy || isUnsaved(tab), isCopy };
  const isHttp = typeOf(content) === 'http';
  return (
    <ItemAccessContext value={access}>
      <VariablesContext value={variables}>
        <div className="flex h-full flex-col">
          {isHttp ? (
            <UrlBar
              tabId={tab.id}
              content={content}
              isSending={response?.status === 'sending'}
              {...saving}
            />
          ) : (
            <ConnectionBar tabId={tab.id} content={content} {...saving} />
          )}
          <SharedStatus tab={tab} record={record} />
          <SplitPanes
            request={
              isHttp ? (
                <RequestEditor tab={tab} record={record} content={content} />
              ) : (
                <ConnectionEditor tab={tab} record={record} content={content} />
              )
            }
            response={
              isHttp ? (
                <ResponsePane tabId={tab.id} response={response} />
              ) : (
                <MessageLog tabId={tab.id} isMqtt={typeOf(content) === 'mqtt'} />
              )
            }
          />
        </div>
      </VariablesContext>
    </ItemAccessContext>
  );
}

/** What is sent and what comes back, below or beside each other. */
function SplitPanes({ request, response }: { request: ReactNode; response: ReactNode }) {
  const position = useReady((s) => s.settings.responsePosition);
  const isBeside = position === 'beside';
  const requestSize = getReady().settings.requestSize;
  return (
    <Group
      key={position}
      orientation={isBeside ? 'horizontal' : 'vertical'}
      defaultLayout={{ request: requestSize, response: 100 - requestSize }}
      onLayoutChanged={({ request: size }) => {
        if (size !== undefined && Math.abs(size - getReady().settings.requestSize) > 0.5) {
          updateSettings({ requestSize: size });
        }
      }}
      className="min-h-0 flex-1 border-t border-line"
    >
      <Panel id="request" minSize="15%">
        {request}
      </Panel>
      <Separator className={separatorStyle(isBeside)} />
      <Panel id="response" minSize="15%">
        {response}
      </Panel>
    </Group>
  );
}

export const separatorStyle = (isVertical: boolean) =>
  `bg-line outline-none data-[separator=active]:bg-brand data-[separator=focus]:bg-brand data-[separator=hover]:bg-field ${
    isVertical ? 'w-px' : 'h-px'
  }`;
