import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import chaiSource from 'chai/index.js?raw';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import {
  failedOutput,
  SCRIPT_MEMORY_MB,
  SCRIPT_TIME_MS,
  scriptOutputSchema,
  type ScriptInput,
  type ScriptOutput,
} from '../../shared/scripts.ts';
import preludeSource from './prelude.js?raw';

/** The assertion library announces plugins through these. Scripts do not get them. */
const beforeChai = `globalThis.Event = class {};
globalThis.EventTarget = class { addEventListener() {} dispatchEvent() {} };`;
const afterChai = `globalThis.chai = { expect, use, util: utils_exports };
delete globalThis.Event;
delete globalThis.EventTarget;`;

/** Larger values let endless recursion reach the end of the thread's own stack. */
const STACK_BYTES = 256 * 1024;
/** For loading the engine's own code, before the script starts. */
const SETUP_MS = 20_000;
/** For collecting what the script did after it was stopped. */
const FINISH_MS = 500;
const MAX_OUTPUT = 64 * 1024 * 1024;

export interface ScriptLimits {
  timeMs: number;
  memoryMb: number;
}
const defaultLimits: ScriptLimits = { timeMs: SCRIPT_TIME_MS, memoryMb: SCRIPT_MEMORY_MB };

let loading: Promise<QuickJSWASMModule> | undefined;

/**
 * Runs one script in a new JavaScript engine of its own, compiled to WebAssembly. Only text goes
 * in and out. The engine has no files, network, timers or access to Node.
 */
export async function runInSandbox(
  input: ScriptInput,
  limits: ScriptLimits = defaultLimits,
): Promise<ScriptOutput> {
  loading ??= newQuickJSWASMModuleFromVariant(variant);
  const runtime = (await loading).newRuntime();
  let deadline = Date.now() + SETUP_MS;
  runtime.setMemoryLimit(limits.memoryMb * 1024 * 1024);
  runtime.setMaxStackSize(STACK_BYTES);
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const context = runtime.newContext();
  let stopped: string | undefined;
  let isBroken = false;
  try {
    // Only text is put in the program, never a value that could be read as code by mistake.
    take(context, context.evalCode(beforeChai)).dispose();
    const chai = `${chaiSource}\n${afterChai}`;
    take(context, context.evalCode(chai, 'chai.js', { type: 'module' })).dispose();
    const control = context.evalCode(preludeSource, 'prelude.js');
    const start = take(context, control);
    const text = context.newString(JSON.stringify(input));
    const hooks = take(context, context.callFunction(start, context.undefined, text));
    text.dispose();
    start.dispose();
    try {
      // Setting up can take a while on a slow computer, and is not the fault of the script.
      deadline = Date.now() + limits.timeMs;
      stopped = runScript(context, hooks, input.source, () => Date.now() > deadline);
      deadline = Date.now() + FINISH_MS;
      const finish = context.getProp(hooks, 'finish');
      const result = take(context, context.callFunction(finish, hooks));
      const output = context.getString(result);
      finish.dispose();
      result.dispose();
      if (output.length > MAX_OUTPUT) return failedOutput('The script made too much data.');
      const checked = scriptOutputSchema.safeParse(JSON.parse(output));
      if (!checked.success) {
        return failedOutput('The script changed more, or larger, values than it can.');
      }
      const { data } = checked;
      if (stopped !== undefined) return { ...data, error: { message: stopped, line: null } };
      if (!data.error) return data;
      const message = explain(data.error.message.replace(/^InternalError: /, ''));
      return { ...data, error: { ...data.error, message } };
    } finally {
      hooks.dispose();
    }
  } catch (error) {
    isBroken = true;
    if (error instanceof ScriptError) return failedOutput(stopped ?? explain(error.message));
    // The thread itself ran out of room before the engine noticed.
    if (error instanceof RangeError) return failedOutput(explain('stack overflow'));
    throw error;
  } finally {
    // An engine that was interrupted cannot always tidy up, so it is dropped as a whole.
    if (stopped === undefined && !isBroken) {
      context.dispose();
      runtime.dispose();
    } else loading = undefined;
  }
}

/** Returns why the script was stopped from outside, if it was. */
function runScript(
  context: QuickJSContext,
  hooks: QuickJSHandle,
  source: string,
  isLate: () => boolean,
): string | undefined {
  try {
    // On one line, so that line numbers in errors are right.
    const script = take(
      context,
      context.evalCode(`(async function () { ${source}\n})`, 'script.js'),
    );
    const run = context.getProp(hooks, 'run');
    try {
      take(context, context.callFunction(run, hooks, script)).dispose();
    } finally {
      run.dispose();
      script.dispose();
    }
    while (context.runtime.hasPendingJob()) {
      const done = context.runtime.executePendingJobs(100);
      if (done.error) {
        const reason = describe(done.error.context, done.error);
        done.dispose();
        throw new ScriptError(reason);
      }
      done.dispose();
      if (isLate()) throw new ScriptError('interrupted');
    }
    return undefined;
  } catch (error) {
    if (error instanceof ScriptError) return explain(error.message);
    throw error;
  }
}

class ScriptError extends Error {}

type Result = ReturnType<QuickJSContext['evalCode']>;

function take(context: QuickJSContext, result: Result): QuickJSHandle {
  if (!result.error) return result.value;
  const reason = describe(context, result.error);
  result.error.dispose();
  throw new ScriptError(reason);
}

function describe(context: QuickJSContext, error: QuickJSHandle): string {
  const dumped: unknown = context.dump(error);
  if (typeof dumped !== 'object' || dumped === null) return String(dumped);
  const { name, message, stack } = dumped as Record<string, unknown>;
  if (name === 'InternalError') return String(message);
  const line = /script\.js:(\d+)/.exec(String(stack))?.[1];
  return `${String(name)}: ${String(message)}${line ? ` (line ${line})` : ''}`;
}

function explain(message: string): string {
  if (message === 'interrupted') {
    return 'The script took too long, so it was stopped. Look for a loop that does not end.';
  }
  if (message === 'out of memory') return 'The script used too much memory, so it was stopped.';
  if (message === 'stack overflow') return 'The script calls itself too many times.';
  return message;
}
