import type { AppEvent, IpcInput, IpcMethod, IpcOutput, IpcResult } from '../shared/ipc.ts';

type Call<M extends IpcMethod> =
  undefined extends IpcInput<M>
    ? () => Promise<IpcResult<IpcOutput<M>>>
    : (input: IpcInput<M>) => Promise<IpcResult<IpcOutput<M>>>;

/** Everything the renderer can reach outside its sandbox. */
export interface PreloadApi {
  appInfo: Call<'app:info'>;
  getLibrary: Call<'library:get'>;
  createWorkspace: Call<'workspaces:create'>;
  renameWorkspace: Call<'workspaces:rename'>;
  deleteWorkspace: Call<'workspaces:delete'>;
  restoreWorkspace: Call<'workspaces:restore'>;
  createProject: Call<'projects:create'>;
  createFolder: Call<'folders:create'>;
  createRequest: Call<'requests:create'>;
  updateRequest: Call<'requests:update'>;
  updateAuth: Call<'auth:update'>;
  setSecret: Call<'secrets:set'>;
  getSecret: Call<'secrets:get'>;
  createEnvironment: Call<'environments:create'>;
  createVariable: Call<'variables:create'>;
  updateVariable: Call<'variables:update'>;
  setVariableSecret: Call<'variables:setSecret'>;
  setLocalValue: Call<'variables:setLocal'>;
  revealVariable: Call<'variables:reveal'>;
  getOAuthToken: Call<'oauth:getToken'>;
  cancelOAuth: Call<'oauth:cancel'>;
  getOAuthStatus: Call<'oauth:status'>;
  forgetOAuthToken: Call<'oauth:forget'>;
  listCookies: Call<'cookies:list'>;
  saveCookie: Call<'cookies:save'>;
  deleteCookie: Call<'cookies:delete'>;
  clearCookies: Call<'cookies:clear'>;
  createExample: Call<'examples:create'>;
  getExampleBody: Call<'examples:body'>;
  renameItem: Call<'tree:rename'>;
  duplicateItem: Call<'tree:duplicate'>;
  deleteItem: Call<'tree:delete'>;
  restoreItems: Call<'tree:restore'>;
  moveItem: Call<'tree:move'>;
  getTabs: Call<'tabs:get'>;
  saveTabs: Call<'tabs:save'>;
  send: Call<'http:send'>;
  cancel: Call<'http:cancel'>;
  releaseResponse: Call<'responses:release'>;
  saveResponse: Call<'responses:save'>;
  chooseFile: Call<'files:choose'>;
  getKnownFiles: Call<'files:known'>;
  getKnownSecrets: Call<'secrets:known'>;
  copyText: Call<'clipboard:write'>;
  getLan: Call<'lan:get'>;
  setDeviceName: Call<'lan:setName'>;
  resetIdentity: Call<'lan:resetIdentity'>;
  offerProject: Call<'lan:offer'>;
  createInvite: Call<'lan:invite'>;
  stopSharing: Call<'lan:stopSharing'>;
  grantAccess: Call<'lan:grant'>;
  revokeAccess: Call<'lan:revoke'>;
  forgetPeer: Call<'lan:forgetPeer'>;
  answerRequest: Call<'lan:answer'>;
  joinDevice: Call<'lan:join'>;
  confirmJoin: Call<'lan:confirmJoin'>;
  cancelJoin: Call<'lan:cancelJoin'>;
  reconnect: Call<'lan:reconnect'>;
  leaveProject: Call<'lan:leave'>;
  setViewing: Call<'lan:viewing'>;
  findSecrets: Call<'lan:findSecrets'>;
  listHistory: Call<'history:list'>;
  getHistoryEntry: Call<'history:get'>;
  deleteHistoryEntry: Call<'history:delete'>;
  clearHistory: Call<'history:clear'>;
  getSettings: Call<'settings:get'>;
  updateSettings: Call<'settings:update'>;
  setSettingsSecret: Call<'settings:setSecret'>;
  /** Returns a function that stops listening. */
  onEvent: (listener: (event: AppEvent) => void) => () => void;
}
