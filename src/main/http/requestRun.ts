import type { Failure } from '../../shared/http.ts';
import type { HeaderList } from '../../shared/records.ts';
import { newRow, type Body, type RequestContent, type RequestData } from '../../shared/requests.ts';
import { Resolver } from '../../shared/resolveRequest.ts';
import {
  emptyReport,
  scriptKindLabels,
  type ScriptInput,
  type ScriptKind,
  type ScriptOutput,
  type ScriptReport,
} from '../../shared/scripts.ts';
import { VariableSet, type Scopes, type VariableValue } from '../../shared/variables.ts';
import type { ScriptSession } from '../scripts/session.ts';
import { AppError } from '../services/errors.ts';
import type { Services } from '../services/index.ts';
import type { ScriptInPlace } from '../services/scripts.ts';
import type { BodyStore } from './bodyStore.ts';
import { sendRequest, type EngineResult, type Network } from './engine.ts';
import { CancelledError, describeFailure, InputError } from './errors.ts';
import { Masker } from './mask.ts';
import type { OAuthService } from './oauth.ts';
import { prepareRequest, type PreparedRequest } from './prepare.ts';

export interface RunTools {
  services: Services;
  network: Network;
  bodies: BodyStore;
  oauth: OAuthService;
  newSession: () => ScriptSession;
}

export interface RequestToRun {
  workspaceId: string;
  requestId: string | null;
  name: string;
  request: RequestContent;
  place: { projectId: string | null; folderId: string | null };
  scripts: Record<ScriptKind, readonly ScriptInPlace[]>;
}

/** Which pass of the runner this is. */
export interface Pass {
  iteration: number;
  iterationCount: number;
  data: ReadonlyMap<string, unknown>;
}
const single: Pass = { iteration: 0, iterationCount: 1, data: new Map() };

export interface Executed extends EngineResult {
  sentAt: number;
  report: ScriptReport;
}

/** Data files can hold numbers and lists. In a request they are text. */
const asText = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? '');

/** Sends one or more requests with their scripts. Script variables last until it is closed. */
export class RequestRun {
  readonly #tools: RunTools;
  readonly #signal: AbortSignal;
  readonly #local = new Map<string, string>();
  #session: ScriptSession | undefined;

  constructor(tools: RunTools, signal: AbortSignal) {
    this.#tools = tools;
    this.#signal = signal;
  }

  close(): void {
    this.#session?.close();
  }

  /** Returns what may be shown: secrets are masked, except in the response itself. */
  async execute(target: RequestToRun, pass = single): Promise<Executed> {
    const { services, network, bodies, oauth } = this.#tools;
    const { cookies, localValues } = services;
    const { workspaceId, place, scripts } = target;
    const { url, settings } = target.request;
    const signal = this.#signal;
    const sentAt = Date.now();
    const started = performance.now();
    const hasScripts = scripts.preRequest.length + scripts.test.length > 0;
    const report = emptyReport();
    const secrets = new Set<string>();
    /** Scripts can put any secret anywhere, not only where the request names one. */
    const readScopes = async () => {
      const scopes = await this.#scopes(place.projectId, pass);
      if (hasScripts) for (const secret of secretsIn(scopes)) secrets.add(secret);
      return scopes;
    };

    let prepared: PreparedRequest | undefined;
    let result: EngineResult;
    try {
      let request: RequestData = target.request;
      for (const script of scripts.preRequest) {
        const input = inputFor(script, target, pass, await readScopes(), requestInput(request));
        const output = await this.#run(script, input, target, report);
        if (output.error) throw stopped(script, output.error);
        if (output.request) request = withChanges(request, output.request);
      }
      const resolver = new Resolver(new VariableSet(await readScopes()));
      try {
        prepared = await prepareRequest(services, oauth, resolver, request, place, signal);
      } finally {
        for (const secret of resolver.secrets) secrets.add(secret);
      }
      result = await sendRequest({
        ...prepared,
        network,
        cookies: {
          headerFor: (address) => cookies.headerFor(workspaceId, address),
          store: (address, headers) => cookies.store(workspaceId, address, headers),
        },
        findFile: (id) => localValues.getFilePath(id),
        newWriter: () => bodies.newWriter(),
        signal,
      });
    } catch (error) {
      const total = performance.now() - started;
      const cause = signal.aborted ? new CancelledError('Cancelled') : error;
      const context = { url, timeoutMs: settings.timeoutMs, proxy: undefined };
      result = {
        exchanges: [],
        timing: { dns: null, connect: null, tls: null, wait: null, download: null, total },
        outcome: { ok: false, failure: describeFailure(cause, context) },
      };
    }

    if (result.outcome.ok && prepared) {
      const response = responseInput(result.outcome, result.timing.total);
      const [first] = result.exchanges;
      const sent = {
        ...requestInput(prepared.request),
        ...(first && { method: first.method, url: first.url, headers: first.requestHeaders }),
      };
      try {
        for (const script of scripts.test) {
          const input = inputFor(script, target, pass, await readScopes(), sent, response);
          await this.#run(script, input, target, report);
        }
        // A test script can make a secret as well, such as a token from the response.
        if (hasScripts) await readScopes();
      } catch (error) {
        if (!signal.aborted) throw error;
        report.errors.push({ source: 'Test scripts', message: 'You stopped them.' });
      }
    }

    // The window and the history only get to see masked secrets.
    const masker = new Masker(secrets);
    const { outcome } = result;
    return {
      sentAt,
      timing: result.timing,
      exchanges: result.exchanges.map((exchange) => masker.exchange(exchange)),
      outcome: outcome.ok ? outcome : { ...outcome, failure: masker.failure(outcome.failure) },
      report: masker.report(report),
    };
  }

  async #scopes(projectId: string | null, { data }: Pass): Promise<Scopes> {
    const { variables, settings } = this.#tools.services;
    const environmentId = projectId && settings.get().activeEnvironments[projectId];
    const plain = (value: string): VariableValue => ({ value, isSecret: false });
    return {
      ...(await variables.scopesFor(projectId, environmentId ?? null)),
      local: new Map([...this.#local].map(([key, value]) => [key, plain(value)])),
      data: new Map([...data].map(([key, value]) => [key, plain(asText(value))])),
    };
  }

  async #run(
    script: ScriptInPlace,
    input: ScriptInput,
    { place }: RequestToRun,
    report: ScriptReport,
  ): Promise<ScriptOutput> {
    const { services, newSession } = this.#tools;
    const environmentId = this.#environmentOf(place.projectId);
    this.#session ??= newSession();
    const environment = environmentId && services.library.nameOfEnvironment(environmentId);
    const run = { ...input, environmentName: environment ?? null };
    const output = await this.#session.run(run, this.#signal);
    const source = `${script.name} · ${scriptKindLabels[script.kind]}`;
    try {
      for (const { scope, key, value } of output.changes) {
        if (scope !== 'local') {
          const owner = { projectId: place.projectId, environmentId };
          await services.variables.setByScript(scope, owner, key, value, services.localActor);
        } else if (value === null) this.#local.delete(key);
        else this.#local.set(key, value);
      }
    } catch (error) {
      // For example, if a secret cannot be encrypted now.
      if (!(error instanceof AppError)) throw error;
      output.error ??= { message: error.message, line: null };
    }
    report.tests.push(...output.tests.map((test) => ({ ...test, source })));
    report.logs.push(...output.logs.map((line) => ({ ...line, source })));
    if (output.error) report.errors.push({ source, message: withLine(output.error) });
    return output;
  }

  #environmentOf(projectId: string | null): string | null {
    const { settings } = this.#tools.services;
    return (projectId && settings.get().activeEnvironments[projectId]) ?? null;
  }
}

function* secretsIn(scopes: Scopes): Generator<string> {
  for (const scope of Object.values(scopes)) {
    for (const { value, isSecret } of scope.values()) if (isSecret && value) yield value;
  }
}

const withLine = ({ message, line }: NonNullable<ScriptOutput['error']>): string =>
  line === null ? message : `${message} (line ${line})`;

const stopped = ({ name }: ScriptInPlace, error: NonNullable<ScriptOutput['error']>) =>
  new InputError(
    'script',
    `The pre-request script of “${name}” failed, so nothing was sent.`,
    withLine(error),
    ['Correct the script, then send again.', 'What it wrote is in the console.'],
  );

function inputFor(
  { kind, source }: ScriptInPlace,
  { name, requestId, place }: RequestToRun,
  { iteration, iterationCount, data }: Pass,
  scopes: Scopes,
  request: ScriptInput['request'],
  response: ScriptInput['response'] = null,
): ScriptInput {
  // A secret without a value on this computer is missing for scripts too.
  const entries = (scope: Scopes[keyof Scopes]) =>
    [...(scope ?? [])].flatMap(([key, { value }]): [string, string][] =>
      value === undefined ? [] : [[key, value]],
    );
  return {
    ...{ kind, source, request, response, environmentName: null },
    info: { requestName: name, requestId, iteration, iterationCount },
    variables: {
      local: entries(scopes.local),
      data: [...data],
      environment: entries(scopes.environment),
      project: place.projectId === null ? null : entries(scopes.project),
      global: entries(scopes.global),
    },
  };
}

function requestInput({ method, url, headers, body }: RequestData): ScriptInput['request'] {
  const inUse = (rows: readonly { enabled: boolean; key: string; value: string }[]) =>
    rows.filter((row) => row.enabled).map(({ key, value }): [string, string] => [key, value]);
  const content = (): ScriptInput['request']['body'] => {
    switch (body.type) {
      case 'none':
        return { mode: 'none' };
      case 'binary':
        return { mode: 'file' };
      case 'raw':
        return { mode: 'raw', raw: body.text };
      case 'graphql':
        return { mode: 'graphql', query: body.query, variables: body.variables };
      case 'urlencoded':
        return { mode: 'urlencoded', rows: inUse(body.rows) };
      case 'form-data':
        return {
          mode: 'formdata',
          rows: inUse(
            body.rows.map((row) =>
              row.kind === 'file' ? { ...row, value: row.file?.fileName ?? '' } : row,
            ),
          ),
        };
    }
  };
  return { method, url, headers: inUse(headers), body: content() };
}

function withChanges(
  request: RequestData,
  { method, url, headers, body }: NonNullable<ScriptOutput['request']>,
): RequestData {
  const rows = (list: HeaderList) => list.map(([key, value]) => newRow(key, value));
  const bodyFor = (): Body => {
    if (body === null) return request.body;
    if ('urlencoded' in body) return { type: 'urlencoded', rows: rows(body.urlencoded) };
    const language =
      request.body.type === 'raw' ? request.body.language : isJson(body.raw) ? 'json' : 'text';
    return { type: 'raw', language, text: body.raw };
  };
  return { ...request, method, url, headers: rows(headers), body: bodyFor() };
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function responseInput(
  { status, statusText, headers, body }: Extract<EngineResult['outcome'], { ok: true }>,
  timeMs: number,
): ScriptInput['response'] {
  return {
    ...{ status, statusText, headers, size: body.size },
    timeMs: Math.round(timeMs),
    body: body.path === undefined ? decode(body.shown, headers) : null,
  };
}

function decode(body: Buffer, headers: HeaderList): string {
  const type = headers.findLast(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  const charset = /charset="?([\w-]+)/i.exec(type)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return body.toString('utf8');
  }
}

export const isFailed = ({ outcome, report }: { outcome: Outcome; report: ScriptReport }) =>
  !outcome.ok || report.errors.length > 0 || report.tests.some((t) => t.status === 'failed');
type Outcome = { ok: true } | { ok: false; failure: Failure };
