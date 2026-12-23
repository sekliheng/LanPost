import type { ErrorCode } from '../../shared/ipc.ts';

/** An error whose message is written for the user. */
export class AppError extends Error {
  override name = 'AppError';
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
