import { ChevronDown } from 'lucide-react';
import { chooseEnvironment, createEnvironment, openPage, setTabProject } from '../lib/actions.ts';
import { canEdit } from '../lib/sharing.ts';
import { projectOfTab } from '../lib/variables.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { useTabs } from '../stores/tabs.ts';
import { Menu, type MenuEntry } from './ui.tsx';

/** Chooses the environment of the project that the open tab belongs to. */
export function EnvironmentPicker() {
  const tab = useTabs((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const ready = useReady((s) => s);
  if (!tab) return null;
  const isUnsavedRequest = tab.kind === 'request' && !ready.requests.has(tab.recordId ?? '');
  const projectId = projectOfTab(tab);
  if (projectId === null && !isUnsavedRequest) return null;

  const list = inOrder([...ready.environments.values()].filter((e) => e.projectId === projectId));
  const chosen = list.find((e) => e.id === ready.settings.activeEnvironments[projectId ?? '']);
  const project = ready.projects.get(projectId ?? '');
  const isReadOnly = !canEdit(projectId, ready);
  const forProject: MenuEntry[] = projectId
    ? [
        {
          label: 'No environment',
          checked: !chosen,
          run: () => chooseEnvironment(projectId, null),
        },
        ...list.map(({ id, name }) => ({
          label: name,
          checked: id === chosen?.id,
          run: () => chooseEnvironment(projectId, id),
        })),
        'line',
        ...(chosen
          ? [
              {
                label: `${isReadOnly ? 'View' : 'Edit'} “${chosen.name}”`,
                run: () => openPage('environment', chosen.id),
              },
            ]
          : []),
        ...(isReadOnly
          ? []
          : [{ label: 'New environment…', run: () => createEnvironment(projectId) }]),
        { label: 'Project variables', run: () => openPage('project', projectId) },
      ]
    : [];
  // A request that is not saved yet can use the variables of any project.
  const workspaceId = activeWorkspace(ready).id;
  const projects = isUnsavedRequest
    ? inOrder([...ready.projects.values()].filter((p) => p.workspaceId === workspaceId))
    : [];
  const forRequest: MenuEntry[] =
    projects.length > 0
      ? [
          ...(projectId ? (['line'] as const) : []),
          { label: 'Use no project', checked: !project, run: () => setTabProject(tab.id, null) },
          ...projects.map(({ id, name }) => ({
            label: `Use project “${name}”`,
            checked: id === projectId,
            run: () => setTabProject(tab.id, id),
          })),
        ]
      : [];
  const label = chosen?.name ?? (projectId ? 'No environment' : 'No project');
  return (
    <Menu
      align="end"
      entries={[
        ...forProject,
        ...forRequest,
        { label: 'Global variables', run: () => openPage('globals') },
      ]}
    >
      <button
        type="button"
        aria-label={`Environment: ${label}`}
        title={project ? `Environment of “${project.name}”` : 'Variables for this request'}
        className="flex h-full max-w-48 shrink-0 items-center gap-1.5 border-l border-line px-3 hover:bg-raised"
      >
        <span className={`truncate ${chosen ? '' : 'text-muted'}`}>{label}</span>
        <ChevronDown size={13} className="shrink-0 text-muted" />
      </button>
    </Menu>
  );
}
