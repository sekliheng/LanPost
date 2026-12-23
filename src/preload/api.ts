import type { AppEvent, IpcInput, IpcMethod, IpcOutput, IpcResult } from '../shared/ipc.ts';

type Call<M extends IpcMethod> =
  undefined extends IpcInput<M>
    ? () => Promise<IpcResult<IpcOutput<M>>>
    : (input: IpcInput<M>) => Promise<IpcResult<IpcOutput<M>>>;

/** Everything the renderer can reach outside its sandbox. */
export interface PreloadApi {
  appInfo: Call<'app:info'>;
  /** Asks GitHub for the newest release. */
  checkForUpdates: Call<'updates:check'>;
  /** Opens the page of a release in the browser. */
  openRelease: Call<'updates:open'>;
  getLibrary: Call<'library:get'>;
  createWorkspace: Call<'workspaces:create'>;
  renameWorkspace: Call<'workspaces:rename'>;
  deleteWorkspace: Call<'workspaces:delete'>;
  restoreWorkspace: Call<'workspaces:restore'>;
  createProject: Call<'projects:create'>;
  /** Any change inside a project, ours or one that others share with us. */
  edit: Call<'library:edit'>;
  setSecret: Call<'secrets:set'>;
  getSecret: Call<'secrets:get'>;
  setLocalValue: Call<'variables:setLocal'>;
  deleteScripted: Call<'variables:deleteScripted'>;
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
  getTabs: Call<'tabs:get'>;
  saveTabs: Call<'tabs:save'>;
  send: Call<'http:send'>;
  cancel: Call<'http:cancel'>;
  listConnections: Call<'connections:list'>;
  openConnection: Call<'connections:open'>;
  closeConnection: Call<'connections:close'>;
  sendMessage: Call<'connections:send'>;
  chooseEvents: Call<'connections:listen'>;
  releaseConnection: Call<'connections:release'>;
  clearMessages: Call<'connections:clear'>;
  searchMessages: Call<'connections:search'>;
  getMessage: Call<'connections:message'>;
  saveMessage: Call<'connections:saveMessage'>;
  exportMessages: Call<'connections:export'>;
  /** Allows exactly these scripts to run from now on. */
  approveScripts: Call<'scripts:approve'>;
  startRun: Call<'runner:start'>;
  stopRun: Call<'runner:stop'>;
  releaseRun: Call<'runner:release'>;
  chooseData: Call<'runner:chooseData'>;
  forgetData: Call<'runner:forgetData'>;
  exportRun: Call<'runner:export'>;
  releaseResponse: Call<'responses:release'>;
  saveResponse: Call<'responses:save'>;
  chooseFile: Call<'files:choose'>;
  getKnownFiles: Call<'files:known'>;
  getKnownSecrets: Call<'secrets:known'>;
  copyText: Call<'clipboard:write'>;
  openLink: Call<'links:open'>;
  chooseImport: Call<'import:choose'>;
  confirmImport: Call<'import:confirm'>;
  forgetImport: Call<'import:forget'>;
  exportProject: Call<'export:project'>;
  getDocs: Call<'docs:get'>;
  generateCode: Call<'code:generate'>;
  getLan: Call<'lan:get'>;
  setDeviceName: Call<'lan:setName'>;
  resetIdentity: Call<'lan:resetIdentity'>;
  offerRoot: Call<'lan:offer'>;
  createInvite: Call<'lan:invite'>;
  stopSharing: Call<'lan:stopSharing'>;
  grantAccess: Call<'lan:grant'>;
  revokeAccess: Call<'lan:revoke'>;
  forgetPeer: Call<'lan:forgetPeer'>;
  answerRequest: Call<'lan:answer'>;
  joinDevice: Call<'lan:join'>;
  confirmJoin: Call<'lan:confirmJoin'>;
  cancelJoin: Call<'lan:cancelJoin'>;
  checkFirewall: Call<'lan:checkFirewall'>;
  reconnect: Call<'lan:reconnect'>;
  leaveRoot: Call<'lan:leave'>;
  setViewing: Call<'lan:viewing'>;
  getActivity: Call<'lan:activity'>;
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
