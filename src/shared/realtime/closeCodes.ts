const meanings: Record<number, string> = {
  1000: 'Closed normally',
  1001: 'The other side is going away, such as a server that restarts',
  1002: 'A protocol error',
  1003: 'A type of data that is not accepted',
  1005: 'No code was given',
  1006: 'The connection was lost without a goodbye',
  1007: 'Data that does not fit its type, such as invalid UTF-8',
  1008: 'The message breaks a rule of the server',
  1009: 'The message is too large',
  1010: 'The server did not agree to a required extension',
  1011: 'The server had an unexpected problem',
  1012: 'The server is restarting',
  1013: 'The server is busy. Try again later',
  1014: 'A gateway got an invalid answer from the server behind it',
  1015: 'The TLS handshake failed',
  3000: 'Not authorized',
  3003: 'Forbidden',
  3008: 'The server waited too long',
};

export function meaningOfClose(code: number): string {
  const known = meanings[code];
  if (known) return known;
  if (code >= 4000 && code < 5000) return 'A code this server chose. Its documentation explains it';
  if (code >= 3000 && code < 4000) return 'A code registered by a library or framework';
  return 'An unknown code';
}

/** Codes after which trying again would only fail again. */
export const isFinalClose = (code: number): boolean => [1000, 1008, 3000, 3003].includes(code);

/** Apps may only send these codes themselves. */
export const canSendClose = (code: number): boolean =>
  code === 1000 || (Number.isInteger(code) && code >= 3000 && code <= 4999);

export const MAX_CLOSE_REASON = 123;
export const isReasonTooLong = (reason: string): boolean =>
  new TextEncoder().encode(reason).length > MAX_CLOSE_REASON;
