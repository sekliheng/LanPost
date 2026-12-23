import { randomUUID } from 'node:crypto';
import type { SendResult } from '../../shared/http.ts';
import type { IpcInput } from '../../shared/ipc.ts';
import type { RequestContent } from '../../shared/requests.ts';
import type { Services } from '../services/index.ts';
import type { BodyStore } from './bodyStore.ts';
import { sendRequest, type EngineResult, type Network } from './engine.ts';
import { describeFailure } from './errors.ts';
import { Masker } from './mask.ts';
import type { OAuthService } from './oauth.ts';
import { createResolver, prepareRequest, type PreparedRequest } from './prepare.ts';

/** Sends requests for the UI, keeps their responses and writes the history. */
export class HttpService {
  readonly #services: Services;
  readonly #network: Network;
  readonly #bodies: BodyStore;
  readonly #oauth: OAuthService;
  readonly #running = new Map<string, AbortController>();

  constructor(services: Services, network: Network, bodies: BodyStore, oauth: OAuthService) {
    this.#services = services;
    this.#network = network;
    this.#bodies = bodies;
    this.#oauth = oauth;
  }

  async send(input: IpcInput<'http:send'>): Promise<SendResult> {
    const { history, library, localActor } = this.#services;
    const { sendId, tabId, workspaceId, requestId, projectId, request } = input;
    const controller = new AbortController();
    this.#running.set(sendId, controller);
    const sentAt = Date.now();
    try {
      const place = (requestId && library.placeOf(requestId)) || { projectId, folderId: null };
      const resolver = await createResolver(this.#services, place.projectId);
      const result = await this.#sendPrepared(workspaceId, controller.signal, request, () =>
        prepareRequest(this.#services, this.#oauth, resolver, request, place, controller.signal),
      );
      // The window and the history only get to see masked secrets.
      const masker = new Masker(resolver.secrets);
      const { timing } = result;
      const exchanges = result.exchanges.map((exchange) => masker.exchange(exchange));
      const outcome = result.outcome.ok
        ? result.outcome
        : { ...result.outcome, failure: masker.failure(result.outcome.failure) };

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

  async #sendPrepared(
    workspaceId: string,
    signal: AbortSignal,
    { url, settings: { timeoutMs } }: RequestContent,
    prepare: () => Promise<PreparedRequest>,
  ): Promise<EngineResult> {
    const { cookies, localValues } = this.#services;
    const started = performance.now();
    let prepared: PreparedRequest;
    try {
      prepared = await prepare();
    } catch (error) {
      const total = performance.now() - started;
      return {
        exchanges: [],
        timing: { dns: null, connect: null, tls: null, wait: null, download: null, total },
        outcome: {
          ok: false,
          failure: describeFailure(error, { url, timeoutMs, proxy: undefined }),
        },
      };
    }
    return sendRequest({
      ...prepared,
      network: this.#network,
      cookies: {
        headerFor: (address) => cookies.headerFor(workspaceId, address),
        store: (address, headers) => cookies.store(workspaceId, address, headers),
      },
      findFile: (id) => localValues.getFilePath(id),
      newWriter: () => this.#bodies.newWriter(),
      signal,
    });
  }

  cancel(sendId: string): void {
    this.#running.get(sendId)?.abort();
  }
}
