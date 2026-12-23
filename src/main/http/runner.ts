import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { IpcOutput } from '../../shared/ipc.ts';
import type { DataFile } from '../../shared/dataFile.ts';
import {
  MAX_RUN,
  writeResults,
  type DataPreview,
  type RunExport,
  type RunOptions,
  type RunResult,
  type RunState,
} from '../../shared/runner.ts';
import { typeLabels } from '../../shared/realtime/request.ts';
import { badgeOf, typeOf } from '../../shared/requests.ts';
import { emptyReport, type ScriptReport } from '../../shared/scripts.ts';
import { AppError } from '../services/errors.ts';
import type { ScriptInPlace } from '../services/scripts.ts';
import { isFailed, RequestRun, type Pass, type RequestToRun, type RunTools } from './requestRun.ts';

const PREVIEW_ROWS = 5;
/** Results go to the window together, so that fast requests do not flood it. */
const BATCH_MS = 100;
const LOGS_KEPT = 50;

interface Run {
  name: string;
  startedAt: number;
  state: RunState;
  results: RunResult[];
  controller: AbortController;
}
type Target = RequestToRun & { requestId: string; path: string[] };

/** Runs the requests of a project or folder in order. */
export class RunnerService {
  readonly #tools: RunTools;
  readonly #runs = new Map<string, Run>();
  readonly #data = new Map<string, DataFile>();

  constructor(tools: RunTools) {
    this.#tools = tools;
  }

  addData(fileName: string, data: DataFile): DataPreview {
    const dataId = randomUUID();
    this.#data.set(dataId, data);
    const { columns, rows } = data;
    const show = (value: unknown) =>
      (typeof value === 'string' ? value : (JSON.stringify(value) ?? '')).slice(0, 200);
    return {
      ...{ dataId, fileName, columns, rowCount: rows.length },
      rows: rows.slice(0, PREVIEW_ROWS).map((row) => columns.map((column) => show(row[column]))),
    };
  }

  forgetData(dataId: string): void {
    this.#data.delete(dataId);
  }

  /** Everything is read once at the start, so edits do not change a run halfway. */
  start(runId: string, options: RunOptions): IpcOutput<'runner:start'> {
    const { library, scriptTrust } = this.#tools.services;
    const { item, iterations, dataId } = options;
    const data = dataId === null ? undefined : this.#data.get(dataId);
    if (dataId !== null && !data) {
      throw new AppError('not_found', 'The data file is no longer loaded. Choose it again.');
    }
    const chosen = new Set(options.requestIds);
    const { name, workspaceId, requests } = library.requestsIn(item);
    const targets = requests
      .filter(({ request }) => chosen.has(request.id))
      .map(({ request, path }): Target => {
        const place = { projectId: request.projectId, folderId: request.folderId };
        // What is skipped runs no scripts, so nobody is asked about them.
        const scripts =
          typeOf(request) === 'http'
            ? library.scriptsFor(request, place)
            : { preRequest: [], test: [] };
        return {
          ...{ workspaceId, requestId: request.id, name: request.name, request, place, scripts },
          path,
        };
      });
    const total = targets.length * iterations;
    if (total === 0) throw new AppError('not_found', 'These requests no longer exist.');
    if (total > MAX_RUN) {
      const limit = MAX_RUN.toLocaleString('en');
      throw new AppError(
        'invalid_input',
        `This would send ${total.toLocaleString('en')} requests. The limit for one run is ${limit}.`,
      );
    }

    const scripts = new Map<string, ScriptInPlace>();
    for (const target of targets) {
      for (const script of [...target.scripts.preRequest, ...target.scripts.test]) {
        scripts.set(`${script.item?.id}/${script.kind}`, script);
      }
    }
    const toApprove = scriptTrust.toApprove([...scripts.values()]);
    if (toApprove.length > 0) return { status: 'approval', scripts: toApprove };
    scriptTrust.noteRun([...scripts.values()]);

    this.release(runId);
    const run: Run = {
      ...{ name, startedAt: Date.now(), state: 'running', results: [] },
      controller: new AbortController(),
    };
    this.#runs.set(runId, run);
    void this.#go(runId, run, targets, options, data?.rows ?? []);
    return { status: 'started', total };
  }

  async #go(
    runId: string,
    run: Run,
    targets: readonly Target[],
    { iterations, delayMs, stopOnFailure }: RunOptions,
    rows: DataFile['rows'],
  ): Promise<void> {
    const { events } = this.#tools.services;
    const { signal } = run.controller;
    const runner = new RequestRun(this.#tools, signal);
    let told = 0;
    const tell = () => {
      const results = run.results.slice(told);
      told = run.results.length;
      events.emit({ type: 'run', runId, state: run.state, results });
    };
    const timer = setInterval(() => told < run.results.length && tell(), BATCH_MS);
    try {
      loop: for (let iteration = 0; iteration < iterations; iteration++) {
        // With fewer rows than iterations, the last row is used again.
        const row = rows[Math.min(iteration, rows.length - 1)] ?? {};
        const pass = { iteration, iterationCount: iterations, data: new Map(Object.entries(row)) };
        for (const target of targets) {
          const isSkipped = typeOf(target.request) !== 'http';
          if (delayMs > 0 && !isSkipped && run.results.length > 0)
            await wait(delayMs, undefined, { signal });
          const result = await this.#sendOne(runner, target, pass, run.results.length);
          // What was cut off halfway says nothing about the request.
          if (signal.aborted) break loop;
          run.results.push(result);
          if (stopOnFailure && result.isFailed) break loop;
          // Lets the app do other work, even if everything answers at once.
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
      const isWhole = run.results.length === targets.length * iterations;
      run.state = isWhole ? 'done' : 'stopped';
    } catch (error) {
      run.state = signal.aborted ? 'stopped' : 'failed';
      if (!signal.aborted) console.error('A run stopped', error);
    } finally {
      clearInterval(timer);
      runner.close();
      tell();
    }
  }

  async #sendOne(
    runner: RequestRun,
    target: Target,
    pass: Pass,
    index: number,
  ): Promise<RunResult> {
    const { requestId, name, path, request } = target;
    const type = typeOf(request);
    if (type !== 'http') {
      return {
        ...{ index, iteration: pass.iteration + 1, requestId, name, path },
        ...{ method: badgeOf(request), url: request.url, status: null, statusText: '' },
        ...{ timeMs: 0, size: null, error: null, report: emptyReport(), isFailed: false },
        skipped: `${typeLabels[type]} requests are not part of a run. Open it to connect.`,
      };
    }
    const executed = await runner.execute(target, pass);
    const { outcome, exchanges, timing, report } = executed;
    if (outcome.ok) this.#tools.bodies.discard(outcome.body);
    const [first] = exchanges;
    return {
      ...{ index, iteration: pass.iteration + 1, requestId, name, path },
      method: first?.method ?? request.method,
      url: first?.url ?? request.url,
      status: outcome.ok ? outcome.status : null,
      statusText: outcome.ok ? outcome.statusText : '',
      timeMs: timing.total,
      size: outcome.ok ? outcome.body.size : null,
      error: outcome.ok ? null : `${outcome.failure.title} ${outcome.failure.detail}`.trim(),
      report: shortened(report),
      isFailed: isFailed(executed),
      skipped: null,
    };
  }

  stop(runId: string): void {
    this.#runs.get(runId)?.controller.abort();
  }

  /** Stops a run and forgets its results. */
  release(runId: string): void {
    this.stop(runId);
    this.#runs.delete(runId);
  }

  /** The results as a file, with a name for it. */
  write(runId: string, format: RunExport): { name: string; text: string } {
    const run = this.#runs.get(runId);
    if (!run) throw new AppError('not_found', 'These results are gone. Run it again.');
    return { name: run.name, text: writeResults(run, format) };
  }
}

const shortened = (report: ScriptReport): ScriptReport =>
  report.logs.length <= LOGS_KEPT
    ? report
    : {
        ...report,
        logs: [
          ...report.logs.slice(0, LOGS_KEPT),
          { level: 'warn', text: 'The rest is left out of a run.', source: 'Runner' },
        ],
      };
