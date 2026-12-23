import type { Db } from '../db/database.ts';
import { getDeviceId } from './device.ts';
import { EventBus } from './events.ts';
import { RecordStore, type Actor } from './recordStore.ts';
import { SettingsService } from './settings.ts';
import { WorkspaceService } from './workspaces.ts';

export interface Services {
  events: EventBus;
  localActor: Actor;
  settings: SettingsService;
  workspaces: WorkspaceService;
}

export function createServices(db: Db): Services {
  const events = new EventBus();
  const records = new RecordStore(db, events);
  const localActor: Actor = { deviceId: getDeviceId(db) };
  const workspaces = new WorkspaceService(records);
  workspaces.ensureOne(localActor);
  return { events, localActor, settings: new SettingsService(db, events), workspaces };
}
