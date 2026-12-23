import type { Db } from '../db/database.ts';
import { ActivityService } from './activity.ts';
import { CookieService } from './cookies.ts';
import { getDeviceId } from './device.ts';
import { EditService } from './edits.ts';
import { EventBus } from './events.ts';
import { HistoryService } from './history.ts';
import { LibraryService } from './library.ts';
import { LocalValues, type Encryptor } from './localValues.ts';
import { RecordStore, type Actor } from './recordStore.ts';
import { PeerService } from './peers.ts';
import { SharedProjects } from './sharedProjects.ts';
import { ScriptTrust } from './scripts.ts';
import { SettingsService } from './settings.ts';
import { TabService } from './tabs.ts';
import { TransferService } from './transfer.ts';
import { VariableService } from './variables.ts';
import { WorkspaceService } from './workspaces.ts';

export interface Services {
  events: EventBus;
  localActor: Actor;
  localValues: LocalValues;
  settings: SettingsService;
  workspaces: WorkspaceService;
  library: LibraryService;
  edits: EditService;
  activity: ActivityService;
  variables: VariableService;
  cookies: CookieService;
  tabs: TabService;
  history: HistoryService;
  peers: PeerService;
  sharedProjects: SharedProjects;
  transfer: TransferService;
  scriptTrust: ScriptTrust;
}

export function createServices(db: Db, encryptor: Encryptor): Services {
  const events = new EventBus();
  const records = new RecordStore(db, events);
  const localActor: Actor = { deviceId: getDeviceId(db) };
  const localValues = new LocalValues(db, encryptor);
  const workspaces = new WorkspaceService(records);
  workspaces.ensureOne(localActor);
  localValues.removeUnusedSecrets();
  const variables = new VariableService(records, events, localValues);
  const scriptTrust = new ScriptTrust(db);
  const library = new LibraryService(db, records, workspaces, variables, localValues);
  return {
    events,
    localActor,
    localValues,
    settings: new SettingsService(db, events, localValues),
    workspaces,
    library,
    edits: new EditService(library, variables, scriptTrust, localActor),
    activity: new ActivityService(db),
    variables,
    cookies: new CookieService(db, events, encryptor, localActor),
    tabs: new TabService(db),
    history: new HistoryService(db, events),
    peers: new PeerService(db, encryptor, localActor.deviceId),
    sharedProjects: new SharedProjects(db, records, localValues, scriptTrust),
    transfer: new TransferService(db, records, library, localValues, scriptTrust),
    scriptTrust,
  };
}
