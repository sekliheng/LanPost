import { app, BrowserWindow, ipcMain } from 'electron';
import {
  appEventSchema,
  EVENT_CHANNEL,
  ipcContract,
  type AppEvent,
  type IpcMethod,
} from '../../shared/ipc.ts';
import { isUiUrl } from '../security.ts';
import type { Services } from '../services/index.ts';
import { dispatch, type Handlers } from './dispatch.ts';

export function registerIpc(services: Services, profile: string): void {
  const { workspaces, settings, localActor } = services;
  const handlers: Handlers = {
    'app:info': () => ({
      version: app.getVersion(),
      platform: process.platform,
      profile,
      dataFolder: app.getPath('userData'),
    }),
    'workspaces:list': () => workspaces.list(),
    'workspaces:create': ({ name }) => workspaces.create(name, localActor),
    'workspaces:rename': ({ id, name }) => workspaces.rename(id, name, localActor),
    'workspaces:delete': ({ id }) => workspaces.delete(id, localActor),
    'workspaces:restore': ({ id }) => workspaces.restore(id, localActor),
    'settings:get': () => settings.get(),
    'settings:update': (changes) => settings.update(changes),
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
