import { create } from 'zustand';
import type { AppInfo } from '../../../shared/ipc.ts';
import type {
  DocumentRecord,
  Environment,
  Example,
  Folder,
  LocalVariable,
  Project,
  RecordChange,
  RequestRecord,
  ScriptVariable,
  Variable,
  Workspace,
} from '../../../shared/records.ts';
import type { LanState } from '../../../shared/lan.ts';
import type { Settings } from '../../../shared/settings.ts';
import { api, unwrap } from '../lib/api.ts';

export interface Records {
  workspaces: ReadonlyMap<string, Workspace>;
  projects: ReadonlyMap<string, Project>;
  folders: ReadonlyMap<string, Folder>;
  requests: ReadonlyMap<string, RequestRecord>;
  examples: ReadonlyMap<string, Example>;
  documents: ReadonlyMap<string, DocumentRecord>;
  environments: ReadonlyMap<string, Environment>;
  variables: ReadonlyMap<string, Variable>;
}

export interface Ready extends Records {
  info: AppInfo;
  settings: Settings;
  lan: LanState;
  /** Values that only this computer has, by variable ID. */
  localVariables: ReadonlyMap<string, LocalVariable>;
  /** What scripts made on this computer, by environment or project ID. */
  scriptVariables: ReadonlyMap<string, readonly ScriptVariable[]>;
}

/** A copy of main's data. Only events from main change it after loading. */
interface DataState {
  ready: Ready | undefined;
}

export const useData = create<DataState>(() => ({ ready: undefined }));

/** For code that runs only once data is loaded. */
export function getReady(): Ready {
  const { ready } = useData.getState();
  if (!ready) throw new Error('Data is not loaded yet.');
  return ready;
}

export function useReady<T>(select: (ready: Ready) => T): T {
  return useData(({ ready }) => {
    if (!ready) throw new Error('Data is not loaded yet.');
    return select(ready);
  });
}

export const inOrder = <T extends { position: number; createdAt: number; id: string }>(
  records: Iterable<T>,
): T[] =>
  [...records].sort(
    (a, b) => a.position - b.position || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
  );

/** The chosen workspace, or the first one if that was deleted. There is always at least one. */
export function activeWorkspace({ settings, workspaces }: Ready): Workspace {
  const found = workspaces.get(settings.activeWorkspaceId ?? '') ?? inOrder(workspaces.values())[0];
  if (!found) throw new Error('There is no workspace.');
  return found;
}

const mapOf = {
  workspace: 'workspaces',
  project: 'projects',
  folder: 'folders',
  request: 'requests',
  example: 'examples',
  document: 'documents',
  environment: 'environments',
  variable: 'variables',
} as const;

/** Applies changes from one transaction. An event older than what is shown is ignored. */
export function applyChanges(records: Records, changes: readonly RecordChange[]): Partial<Records> {
  const updated: Partial<Record<keyof Records, Map<string, unknown>>> = {};
  for (const { recordType, record } of changes) {
    const key = mapOf[recordType];
    const map = (updated[key] ??= new Map<string, unknown>(records[key]));
    const current = map.get(record.id) as { revision: number } | undefined;
    if (current && current.revision >= record.revision) continue;
    if (record.deletedAt === null) map.set(record.id, record);
    else map.delete(record.id);
  }
  return updated as Partial<Records>;
}

const patch = (change: (ready: Ready) => Partial<Ready>) =>
  useData.setState(({ ready }) => (ready ? { ready: { ...ready, ...change(ready) } } : {}));

const byId = <T extends { id: string }>(records: readonly T[]): ReadonlyMap<string, T> =>
  new Map(records.map((record) => [record.id, record]));

const byVariable = (list: readonly LocalVariable[]): ReadonlyMap<string, LocalVariable> =>
  new Map(list.map((local) => [local.variableId, local]));

/** Loads everything, then follows events. Changes that arrive while loading are replayed. */
export async function loadData(): Promise<void> {
  const early: RecordChange[] = [];
  const earlyLocal: LocalVariable[] = [];
  const earlyScripted = new Map<string, readonly ScriptVariable[]>();
  let earlyLan: LanState | undefined;
  const stop = api.onEvent((event) => {
    if (event.type === 'settings') patch(() => ({ settings: event.settings }));
    if (event.type === 'lan') {
      const { state: lan } = event;
      if (!useData.getState().ready) earlyLan = lan;
      patch(() => ({ lan }));
    }
    if (event.type === 'localVariable') {
      const { variable } = event;
      if (!useData.getState().ready) earlyLocal.push(variable);
      patch(({ localVariables }) => ({
        localVariables: byVariable([...localVariables.values(), variable]),
      }));
    }
    if (event.type === 'scriptVariables') {
      const { ownerId, variables } = event;
      if (!useData.getState().ready) earlyScripted.set(ownerId, variables);
      patch(({ scriptVariables }) => ({
        scriptVariables: new Map([...scriptVariables, [ownerId, variables]]),
      }));
    }
    if (event.type !== 'records') return;
    if (useData.getState().ready) patch((ready) => applyChanges(ready, event.changes));
    else early.push(...event.changes);
  });
  try {
    const [info, settings, loadedLan, library] = await Promise.all([
      unwrap(api.appInfo()),
      unwrap(api.getSettings()),
      unwrap(api.getLan()),
      unwrap(api.getLibrary()),
    ]);
    const records: Records = {
      workspaces: byId(library.workspaces),
      projects: byId(library.projects),
      folders: byId(library.folders),
      requests: byId(library.requests),
      examples: byId(library.examples),
      documents: byId(library.documents),
      environments: byId(library.environments),
      variables: byId(library.variables),
    };
    const localVariables = byVariable([...library.localVariables, ...earlyLocal]);
    const scriptVariables = new Map([
      ...Map.groupBy(library.scriptVariables, ({ ownerId }) => ownerId),
      ...earlyScripted,
    ]);
    useData.setState({
      ready: {
        ...{ info, settings, lan: earlyLan ?? loadedLan },
        ...{ localVariables, scriptVariables },
        ...records,
        ...applyChanges(records, early),
      },
    });
  } catch (error) {
    stop();
    throw error;
  }
}
