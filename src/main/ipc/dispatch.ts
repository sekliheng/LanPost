import { z } from 'zod';
import {
  ipcContract,
  type IpcContract,
  type IpcMethod,
  type IpcOutput,
  type IpcResult,
} from '../../shared/ipc.ts';
import { AppError } from '../services/errors.ts';

type ParsedInput<M extends IpcMethod> = z.output<IpcContract[M]['input']>;

export type Handlers = {
  [M in IpcMethod]: (input: ParsedInput<M>) => IpcOutput<M> | Promise<IpcOutput<M>>;
};

/** Validates a call, runs it, and turns every failure into a result the UI can show. */
export async function dispatch(
  handlers: Handlers,
  method: IpcMethod,
  input: unknown,
): Promise<IpcResult<unknown>> {
  const contract = ipcContract[method];
  const parsed = contract.input.safeParse(input);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? 'The input is not valid.';
    return { ok: false, error: { code: 'invalid_input', message } };
  }
  try {
    const handler = handlers[method] as (input: unknown) => unknown;
    return { ok: true, data: contract.output.parse(await handler(parsed.data)) };
  } catch (error) {
    if (error instanceof AppError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    console.error(`${method} failed`, error);
    return {
      ok: false,
      error: {
        code: 'internal',
        message: 'Something went wrong and the change was not saved. Try again.',
      },
    };
  }
}
