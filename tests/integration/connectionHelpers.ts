import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { BodyStore } from '../../src/main/http/bodyStore.ts';
import { createNetwork } from '../../src/main/http/network.ts';
import { OAuthService } from '../../src/main/http/oauth.ts';
import { ConnectionManager } from '../../src/main/realtime/manager.ts';
import { createServices, type Services } from '../../src/main/services/index.ts';
import type { AppEvent } from '../../src/shared/ipc.ts';
import type { RequestRecord } from '../../src/shared/records.ts';
import type { ConnectionStatus, LogEntry, Phase } from '../../src/shared/realtime/connection.ts';
import {
  emptyConnections,
  type ConnectionOf,
  type Outgoing,
  type Payload,
} from '../../src/shared/realtime/request.ts';
import { emptyRequest, type RequestContent } from '../../src/shared/requests.ts';
import { fakeEncryptor, temporaryDatabase, temporaryFolder } from './helpers.ts';

type ConnectionEvent = Extract<AppEvent, { type: 'connection' }>;

export const until = async (isDone: () => unknown, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!isDone()) {
    if (Date.now() > end) throw new Error('This did not happen in time.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** A connection manager with one tab, and what the window would hear of it. */
function watchConnections(services: Services) {
  const network = createNetwork(
    services.settings,
    services.localValues,
    () => Promise.resolve('DIRECT'),
    'Test/1',
  );
  const oauth = new OAuthService({
    ...{ services, network, openBrowser: () => Promise.resolve() },
    bodies: new BodyStore(join(temporaryFolder(), 'bodies')),
  });
  const manager = new ConnectionManager(
    { services, network, oauth },
    { batchMs: 5, retryMs: [20, 40], stableMs: 500 },
  );
  onTestFinished(() => manager.stopAll());
  const tabId = crypto.randomUUID();
  const events: ConnectionEvent[] = [];
  const phases: Phase[] = [];
  const log: LogEntry[] = [];
  let status: ConnectionStatus | undefined;
  services.events.subscribe((event) => {
    if (event.type !== 'connection') return;
    events.push(event);
    for (const entry of event.added) {
      const index = log.findIndex(({ seq }) => seq === entry.seq);
      if (index === -1) log.push(entry);
      else log[index] = entry;
    }
    status = event.status;
    if (phases.at(-1) !== event.status.phase) phases.push(event.status.phase);
  });
  return { manager, tabId, events, phases, log, status: () => status };
}

/** An app without its window, with one project and one tab. */
export async function setUpConnections() {
  const services = createServices(temporaryDatabase(), fakeEncryptor);
  const { status, ...watched } = watchConnections(services);
  const { manager, tabId, log } = watched;
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  const project = services.library.createProject(workspaceId, 'Live', services.localActor);
  const place = { workspaceId, requestId: null, projectId: project.id };
  const openRequest = (request: RequestContent) => manager.open({ tabId, ...place, request });
  const open = (
    url: string,
    changes: Partial<RequestContent> = {},
    options: Partial<ConnectionOf<'websocket'>> = {},
  ) => {
    const connection = { ...emptyConnections.websocket, ...options };
    const base = emptyRequest('websocket');
    const settings = { ...base.settings, timeoutMs: 3_000 };
    openRequest({ ...base, settings, url, ...changes, connection });
  };
  const reach = (phase: Phase) => until(() => status()?.phase === phase);
  /** Until it is connected, or has failed. */
  const settle = () =>
    until(() => !['connecting', 'disconnected', undefined].includes(status()?.phase));
  const connect = async (...input: Parameters<typeof open>) => {
    open(...input);
    await settle();
    if (status()?.phase !== 'connected') throw new Error(JSON.stringify(status()));
  };
  const send = (payload: Payload) => manager.send(tabId, { type: 'websocket', payload });
  const text = (seq: number) => Buffer.from(manager.message(tabId, seq).data).toString();
  const received = () => log.filter((entry) => entry.kind === 'received');
  return {
    ...{ ...watched, services, status, project, workspaceId },
    ...{ open, openRequest, settle, reach, connect, send, text, received },
    history: () => services.history.list(workspaceId, ''),
  };
}

/** Connections of someone whose app is running already, such as one of two people. */
export function connectionsOf({
  services,
  workspaceId,
}: {
  services: Services;
  workspaceId: string;
}) {
  const { manager, tabId, log, status } = watchConnections(services);
  const says = (text: string) => log.some(({ preview }) => preview.includes(text));
  return {
    ...{ log, says, status },
    phase: () => status()?.phase,
    received: () => log.filter(({ kind }) => kind === 'received'),
    send: (message: Outgoing) => manager.send(tabId, message),
    connect: async (request: RequestRecord, projectId: string) => {
      manager.open({ tabId, workspaceId, requestId: request.id, projectId, request });
      await until(() => ['connected', 'error'].includes(status()?.phase ?? ''));
      if (status()?.phase !== 'connected') throw new Error(JSON.stringify(status()));
    },
  };
}
