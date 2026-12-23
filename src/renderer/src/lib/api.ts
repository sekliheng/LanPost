import type { PreloadApi } from '../../../preload/api.ts';
import type { ErrorCode, IpcResult } from '../../../shared/ipc.ts';

declare global {
  interface Window {
    api: PreloadApi;
  }
}

export const api = window.api;

class ApiError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Someone else changed the same field first. */
export const isConflict = (error: unknown) =>
  error instanceof ApiError && error.code === 'conflict';

/** Returns the data, or throws an Error whose message can be shown to the user. */
export async function unwrap<T>(result: Promise<IpcResult<T>>): Promise<T> {
  const value = await result;
  if (!value.ok) throw new ApiError(value.error.code, value.error.message);
  return value.data;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';
