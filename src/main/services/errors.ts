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

/** What to do when secrets cannot be encrypted. */
export const storageHint =
  process.platform === 'linux'
    ? 'Install and unlock GNOME Keyring or KWallet, then start the app again.'
    : 'Unlock your keychain, then try again.';
