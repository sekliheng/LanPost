import { Check, Globe, MoreHorizontal, Plus, SlidersHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Environment } from '../../../shared/records.ts';
import {
  chooseEnvironment,
  createEnvironment,
  createProject,
  deleteItem,
  duplicateItem,
  openPage,
  renameItem,
} from '../lib/actions.ts';
import { canEdit } from '../lib/sharing.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { useTabs } from '../stores/tabs.ts';
import { Button, IconButton, Menu, RightClickMenu, type MenuEntry } from './ui.tsx';

export function EnvironmentSidebar() {
  const workspaceId = useReady((s) => activeWorkspace(s).id);
  const projects = useReady((s) => s.projects);
  const environments = useReady((s) => s.environments);
  const ready = useReady((s) => s);
  const active = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const shown = inOrder([...projects.values()].filter((p) => p.workspaceId === workspaceId));
  return (
    <nav aria-label="Environments" className="flex h-full flex-col bg-panel">
      <h2 className="flex h-11 shrink-0 items-center pl-4 font-semibold">Environments</h2>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <ul>
          <Item
            icon={<Globe size={14} />}
            name="Global variables"
            isActive={active?.kind === 'globals'}
            onOpen={() => openPage('globals')}
          />
        </ul>
        {shown.map(({ id, name }) => {
          const list = inOrder([...environments.values()].filter((e) => e.projectId === id));
          return (
            <section key={id} aria-label={name} className="mt-3">
              <div className="flex items-center justify-between pr-1">
                <h3 className="min-w-0 truncate px-2 text-xs text-muted">{name}</h3>
                {canEdit(id, ready) && (
                  <IconButton
                    label={`New environment in ${name}`}
                    onClick={() => createEnvironment(id)}
                  >
                    <Plus size={14} />
                  </IconButton>
                )}
              </div>
              <ul>
                <Item
                  icon={<SlidersHorizontal size={14} />}
                  name="Project variables"
                  isActive={active?.kind === 'project' && active.recordId === id}
                  onOpen={() => openPage('project', id)}
                />
                {list.map((environment) => (
                  <EnvironmentItem
                    key={environment.id}
                    environment={environment}
                    isReadOnly={!canEdit(id, ready)}
                    isActive={active?.recordId === environment.id}
                  />
                ))}
              </ul>
            </section>
          );
        })}
        {shown.length === 0 && (
          <div className="px-4 py-6 text-center text-muted">
            <p className="mb-3">Environments belong to a project. Create one first.</p>
            <Button onClick={createProject}>Create a project</Button>
          </div>
        )}
      </div>
    </nav>
  );
}

function EnvironmentItem({
  environment: { id, name, projectId },
  isReadOnly,
  isActive,
}: {
  environment: Environment;
  isReadOnly: boolean;
  isActive: boolean;
}) {
  const isChosen = useReady((s) => s.settings.activeEnvironments[projectId] === id);
  const ref = { type: 'environment', id } as const;
  const entries: MenuEntry[] = [
    isChosen
      ? { label: 'Stop using', run: () => chooseEnvironment(projectId, null) }
      : { label: 'Use this environment', run: () => chooseEnvironment(projectId, id) },
    ...(isReadOnly
      ? []
      : ([
          'line',
          { label: 'Rename…', run: () => renameItem(ref, name) },
          { label: 'Duplicate', run: () => duplicateItem(ref) },
          'line',
          { label: 'Delete', danger: true, run: () => deleteItem(ref, name) },
        ] satisfies MenuEntry[])),
  ];
  return (
    <RightClickMenu entries={entries}>
      <Item
        icon={isChosen ? <Check size={14} className="text-accent" /> : null}
        name={name}
        note={isChosen ? 'in use' : undefined}
        isActive={isActive}
        onOpen={() => openPage('environment', id)}
        menu={
          <Menu entries={entries} align="end">
            <button
              type="button"
              aria-label={`Actions for ${name}`}
              className="flex size-5 shrink-0 items-center justify-center rounded text-muted opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal size={14} />
            </button>
          </Menu>
        }
      />
    </RightClickMenu>
  );
}

function Item({
  icon,
  name,
  note,
  isActive,
  onOpen,
  menu,
  ...props
}: React.ComponentProps<'li'> & {
  icon: ReactNode;
  name: string;
  note?: string | undefined;
  isActive: boolean;
  onOpen: () => void;
  menu?: ReactNode;
}) {
  return (
    <li
      {...props}
      className={`group flex h-7 items-center rounded pr-1 ${isActive ? 'bg-selected' : 'hover:bg-hover'}`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded px-2 text-left"
      >
        <span className="flex w-4 shrink-0 justify-center text-muted">{icon}</span>
        <span className="truncate">{name}</span>
        {note && <span className="sr-only">, {note}</span>}
      </button>
      {menu}
    </li>
  );
}
