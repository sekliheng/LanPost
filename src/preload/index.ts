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
  updateAuth: (input) => invoke('auth:update', input),
  setSecret: (input) => invoke('secrets:set', input),
  getSecret: (input) => invoke('secrets:get', input),
  createEnvironment: (input) => invoke('environments:create', input),
  createVariable: (input) => invoke('variables:create', input),
  updateVariable: (input) => invoke('variables:update', input),
  setVariableSecret: (input) => invoke('variables:setSecret', input),
  setLocalValue: (input) => invoke('variables:setLocal', input),
  revealVariable: (input) => invoke('variables:reveal', input),
  getOAuthToken: (input) => invoke('oauth:getToken', input),
  cancelOAuth: (input) => invoke('oauth:cancel', input),
  getOAuthStatus: (input) => invoke('oauth:status', input),
  forgetOAuthToken: (input) => invoke('oauth:forget', input),
  listCookies: (input) => invoke('cookies:list', input),
  saveCookie: (input) => invoke('cookies:save', input),
  deleteCookie: (input) => invoke('cookies:delete', input),
  clearCookies: (input) => invoke('cookies:clear', input),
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
  getKnownSecrets: (input) => invoke('secrets:known', input),
  copyText: (input) => invoke('clipboard:write', input),
  getLan: () => invoke('lan:get'),
  setDeviceName: (input) => invoke('lan:setName', input),
  resetIdentity: () => invoke('lan:resetIdentity'),
  offerProject: (input) => invoke('lan:offer', input),
  createInvite: (input) => invoke('lan:invite', input),
  stopSharing: (input) => invoke('lan:stopSharing', input),
  grantAccess: (input) => invoke('lan:grant', input),
  revokeAccess: (input) => invoke('lan:revoke', input),
  forgetPeer: (input) => invoke('lan:forgetPeer', input),
  answerRequest: (input) => invoke('lan:answer', input),
  joinDevice: (input) => invoke('lan:join', input),
  confirmJoin: () => invoke('lan:confirmJoin'),
  cancelJoin: () => invoke('lan:cancelJoin'),
  reconnect: (input) => invoke('lan:reconnect', input),
  leaveProject: (input) => invoke('lan:leave', input),
  setViewing: (input) => invoke('lan:viewing', input),
  findSecrets: (input) => invoke('lan:findSecrets', input),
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
