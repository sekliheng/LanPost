import { Boxes, Settings, type LucideIcon } from 'lucide-react';
import { openSettings, openWorkspace } from '../lib/actions.ts';
import { useActiveWorkspace } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';
import { Tooltip } from './ui.tsx';

export function IconRail() {
  const current = useActiveWorkspace();
  const activeKind = useUi((s) => s.tabs.find((t) => t.id === s.activeTabId)?.kind);

  return (
    <div className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel py-2">
      <RailButton
        icon={Boxes}
        label="Workspaces"
        active={activeKind === 'workspace'}
        onClick={() => {
          if (current) openWorkspace(current.id);
        }}
      />
      <div className="flex-1" />
      <RailButton
        icon={Settings}
        label="Settings"
        active={activeKind === 'settings'}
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
          active ? 'bg-selected text-accent' : 'text-muted hover:bg-hover hover:text-ink'
        }`}
      >
        <Icon size={19} strokeWidth={1.75} />
      </button>
    </Tooltip>
  );
}
