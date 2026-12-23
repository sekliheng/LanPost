import { Braces, FolderTree, History, Network, Settings, type LucideIcon } from 'lucide-react';
import { openPage, openSettings } from '../lib/actions.ts';
import { useTabs } from '../stores/tabs.ts';
import { useUi } from '../stores/ui.ts';
import { Tooltip } from './ui.tsx';

export function IconRail() {
  const view = useUi((s) => s.sidebarView);
  const kind = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId)?.kind);
  return (
    <div className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-2">
      <RailButton
        icon={FolderTree}
        label="Projects"
        active={view === 'projects'}
        onClick={() => useUi.setState({ sidebarView: 'projects' })}
      />
      <RailButton
        icon={Braces}
        label="Environments"
        active={view === 'environments'}
        onClick={() => useUi.setState({ sidebarView: 'environments' })}
      />
      <RailButton
        icon={History}
        label="History"
        active={view === 'history'}
        onClick={() => useUi.setState({ sidebarView: 'history' })}
      />
      <RailButton
        icon={Network}
        label="Network"
        active={kind === 'network'}
        onClick={() => openPage('network')}
      />
      <div className="flex-1" />
      <RailButton
        icon={Settings}
        label="Settings"
        active={kind === 'settings'}
        onClick={openSettings}
      />
    </div>
  );
}

function RailButton({
  icon: Icon,
  label,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label} side="right">
      <button
        type="button"
        aria-label={label}
        aria-current={active || undefined}
        onClick={onClick}
        className={`flex size-9 items-center justify-center rounded-md ${
          active ? 'bg-selected text-brand' : 'text-muted hover:bg-raised hover:text-ink'
        }`}
      >
        <Icon size={19} strokeWidth={1.75} />
      </button>
    </Tooltip>
  );
}
