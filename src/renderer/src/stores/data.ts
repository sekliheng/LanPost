import { create } from 'zustand';
import type { AppInfo, RecordEvent } from '../../../shared/ipc.ts';
import type { Workspace } from '../../../shared/records.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api, unwrap } from '../lib/api.ts';

interface Ready {
  info: AppInfo;
  settings: Settings;
  workspaces: Workspace[];
}

/** A copy of main's data. Only events from main change it after loading. */
interface DataState {
  ready: Ready | undefined;
}

export const useData = create<DataState>(() => ({ ready: undefined }));

/** For components that render only once data is loaded. */
export function useReady<T>(select: (ready: Ready) => T): T {
  return useData(({ ready }) => {
    if (!ready) throw new Error('Data is not loaded yet.');
    return select(ready);
  });
}

/** The chosen workspace, or the first one if that was deleted. There is always at least one. */
export const useActiveWorkspace = (): Workspace | undefined =>
  useReady(
    (s) => s.workspaces.find((w) => w.id === s.settings.activeWorkspaceId) ?? s.workspaces[0],
  );

export function applyRecordEvent(workspaces: Workspace[], { record }: RecordEvent): Workspace[] {
  const current = workspaces.find((w) => w.id === record.id);
  if (current && current.revision >= record.revision) return workspaces;
  const others = workspaces.filter((w) => w.id !== record.id);
  if (record.deletedAt !== null) return others;
  return [...others, record].sort(
    (a, b) => a.position - b.position || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
  );
}

const patch = (change: (ready: Ready) => Partial<Ready>) =>
  useData.setState(({ ready }) => (ready ? { ready: { ...ready, ...change(ready) } } : {}));

/** Loads everything, then follows events. Events that arrive while loading are replayed. */
export async function loadData(): Promise<void> {
  const early: RecordEvent[] = [];
  const stop = api.onEvent((event) => {
    if (event.type === 'settings') patch(() => ({ settings: event.settings }));
    if (event.type !== 'record') return;
    if (useData.getState().ready) {
      patch(({ workspaces }) => ({ workspaces: applyRecordEvent(workspaces, event) }));
    } else {
      early.push(event);
    }
  });
  try {
    const [info, settings, workspaces] = await Promise.all([
      unwrap(api.appInfo()),
      unwrap(api.getSettings()),
      unwrap(api.listWorkspaces()),
    ]);
    useData.setState({
      ready: { info, settings, workspaces: early.reduce(applyRecordEvent, workspaces) },
    });
  } catch (error) {
    stop();
    throw error;
  }
}
