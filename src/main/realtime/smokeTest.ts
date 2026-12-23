import {
  emptyConnections,
  emptyOutgoing,
  requestTypes,
  type Outgoing,
} from '../../shared/realtime/request.ts';
import { emptyRequest, type RequestContent } from '../../shared/requests.ts';
import type { Services } from '../services/index.ts';
import type { ConnectionManager } from './manager.ts';

/** Long, because the first start of a new app is slow, above all the Intel version on Apple Silicon. */
const PATIENCE_MS = 60_000;
const hello = { format: 'text', text: 'hello from the package' } as const;

/** What to connect with, and what comes back from the test server. */
function plan(type: string, version: string): { request: RequestContent; message: Outgoing } {
  switch (requestTypes.find((known) => known === type)) {
    case 'websocket':
      return {
        request: emptyRequest('websocket'),
        message: { ...emptyOutgoing.websocket, type: 'websocket', payload: hello },
      };
    case 'socketio': {
      const known = (['v4', 'v3', 'v2'] as const).find((v) => v === version) ?? 'v4';
      const connection = { ...emptyConnections.socketio, version: known };
      const message = { ...emptyOutgoing.socketio, event: 'echo', args: [hello] };
      return { request: { ...emptyRequest('socketio'), connection }, message };
    }
    case 'mqtt':
      return {
        request: {
          ...emptyRequest('mqtt'),
          listeners: [
            {
              ...{ type: 'mqtt', id: crypto.randomUUID(), topic: 'smoke/#', qos: 1, enabled: true },
              ...{ color: 'teal', description: '' },
            },
          ],
        },
        message: { ...emptyOutgoing.mqtt, topic: 'smoke/test', qos: 1, payload: hello },
      };
    default:
      throw new Error(`Unknown type ${type}`);
  }
}

/**
 * Connects to a local test server, sends a message and waits for it to come back. Packaging could
 * leave out a library that only loads when it is used. `target` is like "socketio:v2=http://…".
 */
export async function tryConnection(
  target: string,
  { services, connections }: { services: Services; connections: ConnectionManager },
): Promise<void> {
  const [, type = '', version = '', url = ''] = /^(\w+)(?::(\w+))?=(.*)$/.exec(target) ?? [];
  const { request, message } = plan(type, version);
  const tabId = crypto.randomUUID();
  const workspaceId = services.workspaces.list()[0]?.id ?? '';
  let wasSent = false;
  const done = Promise.withResolvers<true>();
  const timer = setTimeout(() => done.reject(new Error('Nothing came back.')), PATIENCE_MS);
  const stop = services.events.subscribe((event) => {
    if (event.type !== 'connection' || event.tabId !== tabId) return;
    const { phase, failure, subscriptions } = event.status;
    if (phase === 'error') done.reject(new Error(failure?.title ?? 'It failed.'));
    const isReady = type !== 'mqtt' || subscriptions.some(({ qos }) => qos !== null);
    if (phase === 'connected' && isReady && !wasSent) {
      wasSent = true;
      connections.send(tabId, message).catch(done.reject);
    }
    if (event.added.some((e) => e.kind === 'received' && e.preview.includes(hello.text))) {
      done.resolve(true);
    }
  });
  try {
    connections.open({
      ...{ tabId, workspaceId, requestId: null, projectId: null },
      request: { ...request, url },
    });
    await done.promise;
  } finally {
    clearTimeout(timer);
    stop();
  }
}
