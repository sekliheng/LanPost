import { randomUUID } from 'node:crypto';
import type { IpcInput, IpcOutput } from '../../shared/ipc.ts';
import { typeOf } from '../../shared/requests.ts';
import { AppError } from '../services/errors.ts';
import { RequestRun, type Executed, type RunTools } from './requestRun.ts';

/** Sends requests for the UI, keeps their responses and writes the history. */
export class HttpService {
  readonly #tools: RunTools;
  readonly #running = new Map<string, AbortController>();

  constructor(tools: RunTools) {
    this.#tools = tools;
  }

  async send(input: IpcInput<'http:send'>): Promise<IpcOutput<'http:send'>> {
    const { library, scriptTrust } = this.#tools.services;
    const { sendId, tabId, workspaceId, requestId, projectId, request, name } = input;
    if (typeOf(request) !== 'http') {
      throw new AppError('invalid_input', 'This type of request is connected, not sent.');
    }
    const place = (requestId && library.placeOf(requestId)) || { projectId, folderId: null };
    const scripts = library.scriptsFor({ ...request, id: requestId, name }, place);
    const all = [...scripts.preRequest, ...scripts.test];
    const toApprove = scriptTrust.toApprove(all);
    if (toApprove.length > 0) return { status: 'approval', scripts: toApprove };
    scriptTrust.noteRun(all);

    const controller = new AbortController();
    this.#running.set(sendId, controller);
    const run = new RequestRun(this.#tools, controller.signal);
    try {
      const target = { workspaceId, requestId, name, request, place, scripts };
      const executed = await run.execute(target);
      this.#addToHistory(input, executed);
      const { sentAt, timing, exchanges, outcome, report } = executed;
      const shared = { sentAt, timing, exchanges, report };
      if (!outcome.ok) return { status: 'sent', result: { ...shared, outcome } };

      const { url, status, statusText, headers, body, transferSize } = outcome;
      const id = randomUUID();
      this.#tools.bodies.put(tabId, { id, url, status, statusText, headers, body });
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
      return { status: 'sent', result: { ...shared, outcome: { ok: true, response } } };
    } finally {
      run.close();
      this.#running.delete(sendId);
    }
  }

  #addToHistory(
    { workspaceId, requestId, request }: IpcInput<'http:send'>,
    { sentAt, timing, exchanges, outcome }: Executed,
  ): void {
    const { history, localActor } = this.#tools.services;
    const [first] = exchanges;
    history.add(
      {
        workspaceId,
        requestId,
        sentAt,
        type: 'http',
        method: first?.method ?? request.method,
        url: first?.url ?? request.url,
        status: outcome.ok ? outcome.status : null,
        error: outcome.ok ? null : outcome.failure.title,
        durationMs: timing.total,
        sizeBytes: outcome.ok ? outcome.body.size : null,
      },
      request,
      localActor,
    );
  }

  cancel(sendId: string): void {
    this.#running.get(sendId)?.abort();
  }
}
