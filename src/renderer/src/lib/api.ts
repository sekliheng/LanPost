import type { PreloadApi } from '../../../preload/api.ts';
import type { IpcResult } from '../../../shared/ipc.ts';

declare global {
  interface Window {
    api: PreloadApi;
  }
}

export const api = window.api;

/** Returns the data, or throws an Error whose message can be shown to the user. */
export async function unwrap<T>(result: Promise<IpcResult<T>>): Promise<T> {
  const value = await result;
  if (!value.ok) throw new Error(value.error.message);
  return value.data;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Try again.';
