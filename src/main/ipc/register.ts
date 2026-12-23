import { clipboard, app, BrowserWindow, ipcMain } from 'electron';
import {
  appEventSchema,
  EVENT_CHANNEL,
  ipcContract,
  type AppEvent,
  type IpcMethod,
  type UpdateCheck,
} from '../../shared/ipc.ts';
import type { BodyStore } from '../http/bodyStore.ts';
import type { LanService } from '../lan/service.ts';
import type { OAuthService } from '../http/oauth.ts';
import type { RunnerService } from '../http/runner.ts';
import type { HttpService } from '../http/service.ts';
import type { ConnectionManager } from '../realtime/manager.ts';
import { isUiUrl } from '../security.ts';
import { generateCode } from '../http/code.ts';
import { AppError } from '../services/errors.ts';
import { AUTH_FIELD } from '../services/localValues.ts';
import type { Services } from '../services/index.ts';
import { releasePage } from '../updates.ts';
import { TransferFiles } from '../transfer/files.ts';
import { dispatch, type Handlers } from './dispatch.ts';
import {
  chooseData,
  chooseFile,
  exportMessages,
  saveMessage,
  saveResponse,
  saveResults,
} from './files.ts';

interface Dependencies {
  services: Services;
  http: HttpService;
  runner: RunnerService;
  connections: ConnectionManager;
  oauth: OAuthService;
  bodies: BodyStore;
  profile: string;
  lan: LanService;
  openBrowser: (url: string) => Promise<void>;
  findUpdate: () => Promise<UpdateCheck>;
}

export function registerIpc(dependencies: Dependencies): void {
  const { services, http, runner, connections, oauth, bodies, profile, lan, openBrowser } =
    dependencies;
  const { findUpdate } = dependencies;
  const { workspaces, library, variables, cookies, tabs, history, settings } = services;
  const { localValues, localActor: me, sharedProjects } = services;
  const files = new TransferFiles(services);
  const handlers: Handlers = {
    'app:info': () => ({
      version: app.getVersion(),
      platform: process.platform,
      profile,
      dataFolder: app.getPath('userData'),
    }),
    'updates:check': () => findUpdate(),
    'updates:open': async ({ version }) => {
      await openBrowser(releasePage(version));
      return undefined;
    },
    'library:get': () => library.getAll(),

    'workspaces:create': ({ name }) => workspaces.create(name, me),
    'workspaces:rename': ({ id, name }) => workspaces.rename(id, name, me),
    'workspaces:delete': ({ id }) => workspaces.delete(id, me),
    'workspaces:restore': ({ id }) => workspaces.restore(id, me),

    'projects:create': ({ workspaceId, name }) => library.createProject(workspaceId, name, me),
    'library:edit': (edit) => lan.edit(edit),
    'secrets:set': ({ secretId, value }) =>
      value === ''
        ? localValues.remove(secretId, AUTH_FIELD)
        : localValues.setSecret(secretId, AUTH_FIELD, value),
    'secrets:known': (ids) => ids.filter((id) => localValues.kindOf(id, AUTH_FIELD) !== undefined),
    'secrets:get': async ({ secretId }) =>
      (await localValues.getSecret(secretId, AUTH_FIELD)) ?? null,

    'variables:setLocal': ({ id, value }) => variables.setLocal(id, value),
    'variables:deleteScripted': ({ ownerId, key }) => variables.deleteSetByScript(ownerId, key),
    'variables:reveal': ({ id }) => variables.reveal(id),

    'examples:create': ({ requestId, name, request, responseId }) => {
      const response = bodies.get(responseId);
      if (!response) {
        throw new AppError('not_found', 'This response is gone. Send the request again.');
      }
      if (response.body.path !== undefined) {
        throw new AppError(
          'not_allowed',
          'This response is too large to keep as an example. Save it to a file instead.',
        );
      }
      const { status, statusText, headers } = response;
      const body = Buffer.from(response.body.shown).toString('base64');
      const fields = { requestId, name, request, status, statusText, headers, body };
      return lan.edit({ kind: 'createExample', ...fields });
    },
    'examples:body': ({ id }) => library.getExampleBody(id),

    'tabs:get': ({ workspaceId }) => tabs.get(workspaceId),
    'tabs:save': ({ workspaceId, saved }) => tabs.save(workspaceId, saved, me),

    'http:send': (input) => http.send(input),
    'connections:open': (input) => connections.open(input),
    'connections:close': ({ tabId, ...how }) => connections.close(tabId, how),
    'connections:send': ({ tabId, message }) => connections.send(tabId, message),
    'connections:listen': ({ tabId, ...choice }) => connections.listen(tabId, choice),
    'connections:list': () => connections.list(),
    'connections:release': ({ tabId }) => connections.release(tabId),
    'connections:clear': ({ tabId }) => connections.clear(tabId),
    'connections:search': ({ tabId, text, after }) => connections.search(tabId, text, after),
    'connections:message': ({ tabId, seq }) => connections.message(tabId, seq),
    'connections:saveMessage': ({ tabId, seq }) => saveMessage(connections, tabId, seq),
    'connections:export': ({ tabId }) => exportMessages(connections, tabId),
    'http:cancel': ({ sendId }) => http.cancel(sendId),
    'scripts:approve': ({ sources }) => services.scriptTrust.approve(sources),

    'runner:start': ({ runId, options }) => runner.start(runId, options),
    'runner:stop': ({ runId }) => runner.stop(runId),
    'runner:release': ({ runId }) => runner.release(runId),
    'runner:chooseData': () => chooseData(runner),
    'runner:forgetData': ({ dataId }) => runner.forgetData(dataId),
    'runner:export': ({ runId, format }) => saveResults(runner, runId, format),

    'oauth:getToken': ({ flowId, auth, projectId, verifyTls }) =>
      oauth.getToken(flowId, auth, projectId, verifyTls),
    'oauth:cancel': ({ flowId }) => oauth.cancel(flowId),
    'oauth:status': ({ auth, projectId }) => oauth.status(auth, projectId),
    'oauth:forget': ({ auth, projectId }) => oauth.forget(auth, projectId),

    'cookies:list': ({ workspaceId }) => cookies.list(workspaceId),
    'cookies:save': ({ workspaceId, cookie, previous }) =>
      cookies.put(workspaceId, cookie, previous),
    'cookies:delete': ({ workspaceId, cookie }) => cookies.delete(workspaceId, cookie),
    'cookies:clear': ({ workspaceId }) => cookies.clear(workspaceId),

    'responses:release': ({ tabId }) => bodies.release(tabId),
    'responses:save': ({ responseId }) => saveResponse(bodies, responseId),

    'files:choose': ({ fileId }) => chooseFile(localValues, fileId),
    'files:known': (ids) => ids.filter((id) => localValues.getFilePath(id) !== undefined),

    'links:open': ({ url }) => openBrowser(url),
    'clipboard:write': ({ text }) => clipboard.writeText(text),

    'import:choose': () => files.chooseImport(),
    'import:confirm': (input) => files.confirmImport(input),
    'import:forget': ({ importId }) => files.forgetImport(importId),
    'export:project': (input) => files.exportProject(input),
    'docs:get': ({ projectId }) => files.docs(projectId),
    'code:generate': (input) => generateCode(services, input),

    'lan:get': () => lan.getState(),
    'lan:setName': ({ name }) => lan.setName(name),
    'lan:resetIdentity': () => lan.resetIdentity(),
    'lan:offer': ({ rootId, role }) => lan.offer(rootId, role),
    'lan:invite': ({ rootId, role }) => lan.invite(rootId, role),
    'lan:stopSharing': ({ rootId }) => lan.stopSharing(rootId),
    'lan:grant': ({ rootId, peerId, role }) => lan.grant(rootId, peerId, role),
    'lan:revoke': ({ rootId, peerId }) => lan.revoke(rootId, peerId),
    'lan:forgetPeer': ({ peerId }) => lan.forgetPeer(peerId),
    'lan:answer': ({ requestId, roots }) => lan.answer(requestId, roots),
    'lan:join': ({ target, workspaceId }) => {
      if (target.kind === 'code') lan.joinWithCode(target.code, workspaceId);
      else if (target.kind === 'address') lan.joinAddress(target.address, workspaceId);
      else lan.joinNearby(target.deviceId, workspaceId);
    },
    'lan:confirmJoin': () => lan.confirmJoin(),
    'lan:cancelJoin': () => lan.cancelJoin(),
    'lan:checkFirewall': () => lan.checkFirewall(),
    'lan:reconnect': ({ peerId }) => lan.reconnect(peerId),
    'lan:leave': ({ rootId }) => lan.leave(rootId),
    'lan:viewing': ({ item }) => lan.setViewing(item),
    'lan:activity': ({ rootId }) => lan.activity(rootId),
    'lan:findSecrets': ({ rootId }) => sharedProjects.findSecrets(rootId),

    'history:list': ({ workspaceId, search }) => history.list(workspaceId, search),
    'history:get': ({ id }) => history.get(id),
    'history:delete': ({ id }) => history.delete(id),
    'history:clear': ({ workspaceId }) => history.clear(workspaceId),

    'settings:get': () => settings.get(),
    'settings:update': (changes) => settings.update(changes),
    'settings:setSecret': ({ secret, value }) => settings.setSecret(secret, value),
  };

  for (const method of Object.keys(ipcContract) as IpcMethod[]) {
    ipcMain.handle(method, (event, input: unknown) => {
      const frame = event.senderFrame;
      if (!frame || frame.parent !== null || !isUiUrl(frame.url)) {
        throw new Error('Blocked a call from an unknown page.');
      }
      return dispatch(handlers, method, input);
    });
  }
  services.events.subscribe(sendToWindows);
}

export function sendToWindows(event: AppEvent): void {
  const checked = appEventSchema.parse(event);
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(EVENT_CHANNEL, checked);
  }
}
