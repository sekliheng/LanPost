import { Pencil, Plus, Trash2 } from 'lucide-react';
import { deleteWorkspace, openWorkspace } from '../lib/actions.ts';
import { useActiveWorkspace, useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';
import { IconButton } from './ui.tsx';

export function Sidebar() {
  const workspaces = useReady((s) => s.workspaces);
  const activeId = useActiveWorkspace()?.id;
  const setNaming = useUi((s) => s.setNaming);

  return (
    <nav
      aria-label="Workspaces"
      className="flex w-60 shrink-0 flex-col border-r border-line bg-panel"
    >
      <div className="flex h-9 items-center justify-between pr-2 pl-3">
        <h2 className="font-semibold">Workspaces</h2>
        <IconButton label="New workspace" onClick={() => setNaming('new')}>
          <Plus size={15} />
        </IconButton>
      </div>
      <ul className="flex-1 overflow-y-auto px-1.5 pb-2">
        {workspaces.map((workspace) => (
          <li
            key={workspace.id}
            className={`group flex h-7 items-center rounded pr-1 ${
              workspace.id === activeId ? 'bg-selected' : 'hover:bg-hover'
            }`}
          >
            <button
              type="button"
              aria-current={workspace.id === activeId || undefined}
              onClick={() => openWorkspace(workspace.id)}
              className="h-full min-w-0 flex-1 truncate rounded px-2 text-left"
            >
              {workspace.name}
            </button>
            <div className="flex opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
              <IconButton
                label={`Rename ${workspace.name}`}
                onClick={() => setNaming(workspace.id)}
              >
                <Pencil size={13} />
              </IconButton>
              <IconButton
                label={`Delete ${workspace.name}`}
                onClick={() => void deleteWorkspace(workspace)}
              >
                <Trash2 size={13} />
              </IconButton>
            </div>
          </li>
        ))}
      </ul>
    </nav>
  );
}
