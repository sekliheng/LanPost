import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppEvent, IpcMethod } from '../shared/ipc.ts';
import type { PreloadApi } from './api.ts';

// Type-only imports keep zod out of the preload. Main does the validation.
const eventChannel = 'app:event' satisfies typeof import('../shared/ipc.ts').EVENT_CHANNEL;

const invoke = (method: IpcMethod, input?: unknown) => ipcRenderer.invoke(method, input);

const api: PreloadApi = {
  appInfo: () => invoke('app:info'),
  listWorkspaces: () => invoke('workspaces:list'),
  createWorkspace: (input) => invoke('workspaces:create', input),
  renameWorkspace: (input) => invoke('workspaces:rename', input),
  deleteWorkspace: (input) => invoke('workspaces:delete', input),
  restoreWorkspace: (input) => invoke('workspaces:restore', input),
  getSettings: () => invoke('settings:get'),
  updateSettings: (input) => invoke('settings:update', input),
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, event: AppEvent) => listener(event);
    ipcRenderer.on(eventChannel, handler);
    return () => ipcRenderer.removeListener(eventChannel, handler);
  },
};

contextBridge.exposeInMainWorld('api', api);
