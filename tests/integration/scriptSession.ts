import type { ScriptSession } from '../../src/main/scripts/session.ts';
import { runInSandbox } from '../../src/main/scripts/sandbox.ts';

/** The same sandbox as in the app, but without a thread of its own. */
export const newSession = (): ScriptSession => ({
  run: async (input, signal) => {
    signal.throwIfAborted();
    const output = await runInSandbox(input);
    signal.throwIfAborted();
    return output;
  },
  close: () => undefined,
});
