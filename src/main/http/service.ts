import { randomUUID } from 'node:crypto';
import type { SendResult } from '../../shared/http.ts';
import type { IpcInput } from '../../shared/ipc.ts';
import type { Services } from '../services/index.ts';
import type { BodyStore } from './bodyStore.ts';
import { sendRequest, type Network } from './engine.ts';

/** Sends requests for the UI, keeps their responses and writes the history. */
export class HttpService {
  readonly #services: Services;
  readonly #network: Network;
  readonly #bodies: BodyStore;
  readonly #running = new Map<string, AbortController>();

  constructor(services: Services, network: Network, bodies: BodyStore) {
    this.#services = services;
    this.#network = network;
    this.#bodies = bodies;
  }

  async send(input: IpcInput<'http:send'>): Promise<SendResult> {
    const { history, localValues, localActor } = this.#services;
    const { sendId, tabId, workspaceId, requestId, request } = input;
    const controller = new AbortController();
    this.#running.set(sendId, controller);
    const sentAt = Date.now();
    try {
      const { exchanges, timing, outcome } = await sendRequest({
        request,
        network: this.#network,
        findFile: (id) => localValues.getFilePath(id),
        newWriter: () => this.#bodies.newWriter(),
        signal: controller.signal,
      });

      history.add(
        {
          workspaceId,
          requestId,
          sentAt,
          method: request.method,
          url: exchanges[0]?.url ?? request.url,
          status: outcome.ok ? outcome.status : null,
          error: outcome.ok ? null : outcome.failure.title,
          durationMs: timing.total,
          sizeBytes: outcome.ok ? outcome.body.size : null,
        },
        request,
        localActor,
      );
      if (!outcome.ok) return { sentAt, timing, exchanges, outcome };

      const { url, status, statusText, headers, body, transferSize } = outcome;
      const id = randomUUID();
      this.#bodies.put(tabId, { id, url, status, statusText, headers, body });
      const response = {
        id,
        status,
        statusText,
        headers,
        bodySize: body.size,
        transferSize,
        body: new Uint8Array(body.shown),
        isPartial: body.path !== undefined,
      };
      return { sentAt, timing, exchanges, outcome: { ok: true, response } };
    } finally {
      this.#running.delete(sendId);
    }
  }

  cancel(sendId: string): void {
    this.#running.get(sendId)?.abort();
  }
}
