import { parentPort } from 'node:worker_threads';
import type { ScriptInput } from '../../shared/scripts.ts';
import { runInSandbox } from './sandbox.ts';

parentPort?.on('message', (input: ScriptInput) => {
  // If the engine itself fails, the error ends this thread, and the next script gets a new one.
  void runInSandbox(input).then((output) => parentPort?.postMessage(output));
});
