import type { AppEvent, IpcInput, IpcMethod, IpcOutput, IpcResult } from '../shared/ipc.ts';

type Call<M extends IpcMethod> =
  undefined extends IpcInput<M>
    ? () => Promise<IpcResult<IpcOutput<M>>>
    : (input: IpcInput<M>) => Promise<IpcResult<IpcOutput<M>>>;

/** Everything the renderer can reach outside its sandbox. */
export interface PreloadApi {
  appInfo: Call<'app:info'>;
  listWorkspaces: Call<'workspaces:list'>;
  createWorkspace: Call<'workspaces:create'>;
  renameWorkspace: Call<'workspaces:rename'>;
  deleteWorkspace: Call<'workspaces:delete'>;
  restoreWorkspace: Call<'workspaces:restore'>;
  getSettings: Call<'settings:get'>;
  updateSettings: Call<'settings:update'>;
  /** Returns a function that stops listening. */
  onEvent: (listener: (event: AppEvent) => void) => () => void;
}
