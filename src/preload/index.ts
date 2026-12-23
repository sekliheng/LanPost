import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AppEvent, IpcMethod } from '../shared/ipc.ts';
import type { PreloadApi } from './api.ts';

// Type-only imports keep zod out of the preload. Main does the validation.
const eventChannel = 'app:event' satisfies typeof import('../shared/ipc.ts').EVENT_CHANNEL;

const invoke = (method: IpcMethod, input?: unknown) => ipcRenderer.invoke(method, input);

const api: PreloadApi = {
  appInfo: () => invoke('app:info'),
  getLibrary: () => invoke('library:get'),
  createWorkspace: (input) => invoke('workspaces:create', input),
  renameWorkspace: (input) => invoke('workspaces:rename', input),
  deleteWorkspace: (input) => invoke('workspaces:delete', input),
  restoreWorkspace: (input) => invoke('workspaces:restore', input),
  createProject: (input) => invoke('projects:create', input),
  createFolder: (input) => invoke('folders:create', input),
  createRequest: (input) => invoke('requests:create', input),
  updateRequest: (input) => invoke('requests:update', input),
  createExample: (input) => invoke('examples:create', input),
  getExampleBody: (input) => invoke('examples:body', input),
  renameItem: (input) => invoke('tree:rename', input),
  duplicateItem: (input) => invoke('tree:duplicate', input),
  deleteItem: (input) => invoke('tree:delete', input),
  restoreItems: (input) => invoke('tree:restore', input),
  moveItem: (input) => invoke('tree:move', input),
  getTabs: (input) => invoke('tabs:get', input),
  saveTabs: (input) => invoke('tabs:save', input),
  send: (input) => invoke('http:send', input),
  cancel: (input) => invoke('http:cancel', input),
  releaseResponse: (input) => invoke('responses:release', input),
  saveResponse: (input) => invoke('responses:save', input),
  chooseFile: (input) => invoke('files:choose', input),
  getKnownFiles: (input) => invoke('files:known', input),
  listHistory: (input) => invoke('history:list', input),
  getHistoryEntry: (input) => invoke('history:get', input),
  deleteHistoryEntry: (input) => invoke('history:delete', input),
  clearHistory: (input) => invoke('history:clear', input),
  getSettings: () => invoke('settings:get'),
  updateSettings: (input) => invoke('settings:update', input),
  setSettingsSecret: (input) => invoke('settings:setSecret', input),
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, event: AppEvent) => listener(event);
    ipcRenderer.on(eventChannel, handler);
    return () => ipcRenderer.removeListener(eventChannel, handler);
  },
};

contextBridge.exposeInMainWorld('api', api);
