import type { Worker } from 'node:worker_threads';
import {
  failedOutput,
  SCRIPT_TIME_MS,
  type ScriptInput,
  type ScriptOutput,
} from '../../shared/scripts.ts';
import createWorker from './worker.ts?nodeWorker';

/** Runs scripts one after another. */
export interface ScriptSession {
  run(input: ScriptInput, signal: AbortSignal): Promise<ScriptOutput>;
  close(): void;
}

/** The engine stops scripts itself. This is for when it cannot. Starting it may be slow too. */
const LAST_RESORT_MS = SCRIPT_TIME_MS + 25_000;

/** Keeps scripts off the main thread, so they can always be stopped. */
export class WorkerSession implements ScriptSession {
  #worker: Worker | undefined;

  run(input: ScriptInput, signal: AbortSignal): Promise<ScriptOutput> {
    signal.throwIfAborted();
    const worker = (this.#worker ??= createWorker({
      env: {},
      execArgv: [],
      resourceLimits: { stackSizeMb: 16, maxOldGenerationSizeMb: 512 },
    }));
    return new Promise<ScriptOutput>((resolve, reject) => {
      const settle = (work: () => void) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        // Only our own: Node listens as well, and a worker without that never answers again.
        worker.off('message', onMessage).off('error', onError).off('exit', onExit);
        work();
      };
      const giveUp = (message: string) =>
        settle(() => {
          this.close();
          resolve(failedOutput(message));
        });
      const cancel = () =>
        settle(() => {
          this.close();
          reject(signal.reason as Error);
        });
      const timer = setTimeout(
        () => giveUp('The script took too long, so it was stopped.'),
        LAST_RESORT_MS,
      );
      signal.addEventListener('abort', cancel);
      const onMessage = (output: ScriptOutput) => settle(() => resolve(output));
      const onError = () => giveUp('The script used too much memory or nested too deeply.');
      const onExit = () => giveUp('The script could not be finished.');
      worker.on('message', onMessage).on('error', onError).on('exit', onExit);
      worker.postMessage(input);
    });
  }

  close(): void {
    const worker = this.#worker;
    this.#worker = undefined;
    // An error that arrives after this has nobody to tell.
    worker?.on('error', () => undefined);
    void worker?.terminate();
  }
}
