import { clipboard, app, BrowserWindow, ipcMain } from 'electron';
import {
  appEventSchema,
  EVENT_CHANNEL,
  ipcContract,
  type AppEvent,
  type IpcMethod,
} from '../../shared/ipc.ts';
import type { BodyStore } from '../http/bodyStore.ts';
import type { LanService } from '../lan/service.ts';
import type { OAuthService } from '../http/oauth.ts';
import type { HttpService } from '../http/service.ts';
import { isUiUrl } from '../security.ts';
import { AppError } from '../services/errors.ts';
import { AUTH_FIELD } from '../services/localValues.ts';
import type { Services } from '../services/index.ts';
import { dispatch, type Handlers } from './dispatch.ts';
import { chooseFile, saveResponse } from './files.ts';

interface Dependencies {
  services: Services;
  http: HttpService;
  oauth: OAuthService;
  bodies: BodyStore;
  profile: string;
  lan: LanService;
}

export function registerIpc({ services, http, oauth, bodies, profile, lan }: Dependencies): void {
  const { workspaces, library, variables, cookies, tabs, history, settings } = services;
  const { localValues, localActor: me, sharedProjects } = services;
  const handlers: Handlers = {
    'app:info': () => ({
      version: app.getVersion(),
      platform: process.platform,
      profile,
      dataFolder: app.getPath('userData'),
    }),
    'library:get': () => library.getAll(),

    'workspaces:create': ({ name }) => workspaces.create(name, me),
    'workspaces:rename': ({ id, name }) => workspaces.rename(id, name, me),
    'workspaces:delete': ({ id }) => workspaces.delete(id, me),
    'workspaces:restore': ({ id }) => workspaces.restore(id, me),

    'projects:create': ({ workspaceId, name }) => library.createProject(workspaceId, name, me),
    'folders:create': ({ projectId, parentId, name }) =>
      library.createFolder(projectId, parentId, name, me),
    'requests:create': ({ projectId, folderId, name, content }) =>
      library.createRequest({ projectId, folderId }, name, content, me),
    'requests:update': ({ id, changes }) => library.updateRequest(id, changes, me),
    'auth:update': ({ item, auth }) => library.updateAuth(item, auth, me),
    'secrets:set': ({ secretId, value }) =>
      value === ''
        ? localValues.remove(secretId, AUTH_FIELD)
        : localValues.setSecret(secretId, AUTH_FIELD, value),
    'secrets:known': (ids) => ids.filter((id) => localValues.kindOf(id, AUTH_FIELD) !== undefined),
    'secrets:get': async ({ secretId }) =>
      (await localValues.getSecret(secretId, AUTH_FIELD)) ?? null,

    'environments:create': ({ projectId, name }) => library.createEnvironment(projectId, name, me),
    'variables:create': ({ projectId, environmentId, ...fields }) =>
      variables.create({ projectId, environmentId }, fields, me),
    'variables:update': ({ id, changes }) => variables.update(id, changes, me),
    'variables:setSecret': ({ id, isSecret }) => variables.setSecret(id, isSecret, me),
    'variables:setLocal': ({ id, value }) => variables.setLocal(id, value),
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
      const saved = { ...response, body: response.body.shown };
      return library.createExample(requestId, name, request, saved, me);
    },
    'examples:body': ({ id }) => library.getExampleBody(id),

    'tree:rename': ({ item, name }) => library.rename(item, name, me),
    'tree:duplicate': (item) => library.duplicate(item, me),
    'tree:delete': (item) => library.delete(item, me),
    'tree:restore': (items) => library.restore(items, me),
    'tree:move': ({ item, parent, beforeId }) => library.move(item, parent, beforeId, me),

    'tabs:get': ({ workspaceId }) => tabs.get(workspaceId),
    'tabs:save': ({ workspaceId, saved }) => tabs.save(workspaceId, saved, me),

    'http:send': (input) => http.send(input),
    'http:cancel': ({ sendId }) => http.cancel(sendId),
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

    'clipboard:write': ({ text }) => clipboard.writeText(text),

    'lan:get': () => lan.getState(),
    'lan:setName': ({ name }) => lan.setName(name),
    'lan:resetIdentity': () => lan.resetIdentity(),
    'lan:offer': ({ projectId }) => lan.offer(projectId),
    'lan:invite': ({ projectId }) => lan.invite(projectId),
    'lan:stopSharing': ({ projectId }) => lan.stopSharing(projectId),
    'lan:grant': ({ projectId, peerId }) => lan.grant(projectId, peerId),
    'lan:revoke': ({ projectId, peerId }) => lan.revoke(projectId, peerId),
    'lan:forgetPeer': ({ peerId }) => lan.forgetPeer(peerId),
    'lan:answer': ({ requestId, projectIds }) => lan.answer(requestId, projectIds),
    'lan:join': ({ target, workspaceId }) => {
      if (target.kind === 'code') lan.joinWithCode(target.code, workspaceId);
      else if (target.kind === 'address') lan.joinAddress(target.address, workspaceId);
      else lan.joinNearby(target.deviceId, workspaceId);
    },
    'lan:confirmJoin': () => lan.confirmJoin(),
    'lan:cancelJoin': () => lan.cancelJoin(),
    'lan:reconnect': ({ peerId }) => lan.reconnect(peerId),
    'lan:leave': ({ projectId }) => lan.leave(projectId),
    'lan:viewing': ({ item }) => lan.setViewing(item),
    'lan:findSecrets': ({ projectId }) => sharedProjects.findSecrets(projectId),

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
