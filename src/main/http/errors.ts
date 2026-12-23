import type { Failure } from '../../shared/http.ts';
import { UrlError } from '../../shared/url.ts';

/** A problem with the request itself, found before or while sending it. */
export class InputError extends Error {
  override name = 'InputError';
  readonly failure: Failure;

  constructor(kind: Failure['kind'], title: string, detail: string, hints: string[]) {
    super(title);
    this.failure = { kind, title, detail, hints };
  }
}

export class TimeoutError extends Error {
  override name = 'TimeoutError';
}

export class CancelledError extends Error {
  override name = 'CancelledError';
}

interface Context {
  url: string;
  timeoutMs: number;
  proxy: string | undefined;
}

const TLS_HINTS = {
  trust: [
    'If this server uses a company or self-made certificate, add its CA certificate in Settings.',
    'For a test server you trust, turn off “Verify TLS certificate” in this request’s Settings tab.',
  ],
};

const tlsProblems: Record<string, [title: string, hints: string[]]> = {
  CERT_HAS_EXPIRED: [
    'The server’s certificate has expired.',
    ['Ask the server’s owner to renew it.', 'Check that this computer’s date and time are right.'],
  ],
  CERT_NOT_YET_VALID: [
    'The server’s certificate is not valid yet.',
    ['Check that this computer’s date and time are right.'],
  ],
  ERR_TLS_CERT_ALTNAME_INVALID: [
    'The server’s certificate is for a different host name.',
    ['Check the host name in the URL.', 'The request may be reaching the wrong server.'],
  ],
  DEPTH_ZERO_SELF_SIGNED_CERT: ['The server’s certificate is self-signed.', TLS_HINTS.trust],
  SELF_SIGNED_CERT_IN_CHAIN: [
    'The server’s certificate comes from an authority this computer does not trust.',
    TLS_HINTS.trust,
  ],
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: [
    'The server’s certificate could not be verified.',
    TLS_HINTS.trust,
  ],
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: [
    'The server’s certificate comes from an authority this computer does not trust.',
    TLS_HINTS.trust,
  ],
};

/** Errors such as "connection refused on both IPv4 and IPv6" hold the cause one level down. */
function codeOf(error: unknown): string {
  const { code, cause, errors } = (error ?? {}) as {
    code?: unknown;
    cause?: unknown;
    errors?: unknown[];
  };
  if (typeof code === 'string') return code;
  return cause ? codeOf(cause) : errors?.length ? codeOf(errors[0]) : '';
}

/** Says what went wrong and what to try. */
export function describeFailure(error: unknown, { url, timeoutMs, proxy }: Context): Failure {
  if (error instanceof InputError) return error.failure;
  if (error instanceof UrlError) {
    return { kind: 'input', title: error.message, detail: '', hints: [] };
  }
  if (error instanceof CancelledError) {
    return { kind: 'cancelled', title: 'Request cancelled', detail: '', hints: [] };
  }

  const code = codeOf(error);
  const message = error instanceof Error ? error.message : String(error);
  const detail = code && !message.includes(code) ? `${message} (${code})` : message;
  const target = URL.canParse(url) ? new URL(url) : undefined;
  const host = proxy ?? target?.host ?? url;
  const what = proxy ? `the proxy ${proxy}` : host;
  const proxyHint = proxy ? ['Check the proxy in Settings.'] : [];

  if (error instanceof TimeoutError) {
    return {
      kind: 'timeout',
      title: `No answer from ${what} within ${timeoutMs / 1000} seconds.`,
      detail: '',
      hints: [
        ...proxyHint,
        'Check that the server is running and reachable from this network.',
        'If the server is just slow, raise the timeout in this request’s Settings tab.',
      ],
    };
  }

  const tls = tlsProblems[code];
  if (tls) return { kind: 'tls', title: tls[0], detail, hints: tls[1] };

  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return {
        kind: 'dns',
        title: `The address of ${proxy ? what : `“${target?.hostname ?? url}”`} could not be found.`,
        detail,
        hints: [
          ...proxyHint,
          'Check the host name for typing mistakes.',
          'Check your network connection. An internal name may need a VPN.',
        ],
      };
    case 'ECONNREFUSED':
      return {
        kind: 'refused',
        title: `${proxy ? 'The proxy' : 'The server'} at ${host} refused the connection.`,
        detail,
        hints: [
          ...proxyHint,
          'Check that the server is running.',
          'Check the port number in the URL.',
        ],
      };
    case 'ETIMEDOUT':
      return {
        kind: 'timeout',
        title: `Connecting to ${what} took too long.`,
        detail,
        hints: [...proxyHint, 'A firewall may be blocking the connection, or the server is off.'],
      };
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return {
        kind: 'network',
        title: `${host} cannot be reached from this network.`,
        detail,
        hints: [
          ...proxyHint,
          'Check your network connection or VPN.',
          'On a Mac, check that this app is allowed in System Settings → Privacy & Security → Local Network.',
        ],
      };
    case 'ECONNRESET':
    case 'EPIPE':
    case 'UND_ERR_SOCKET':
      return {
        kind: 'network',
        title: `${proxy ? 'The proxy' : 'The server'} closed the connection before the response was complete.`,
        detail,
        hints: [
          ...proxyHint,
          'Try again. If it keeps happening, check the server’s log.',
          ...(target?.protocol === 'http:' ? ['The server may expect https://.'] : []),
        ],
      };
    case 'UND_ERR_INVALID_ARG':
    case 'UND_ERR_NOT_SUPPORTED':
    case 'UND_ERR_REQ_CONTENT_LENGTH_MISMATCH':
      return {
        kind: 'input',
        title: 'This request cannot be sent as it is.',
        detail,
        hints: ['Check the Headers tab for a header that is not allowed or does not fit the body.'],
      };
  }

  if (/^(ERR_SSL|ERR_TLS|ERR_OSSL|EPROTO)/.test(code)) {
    const isPlain = /WRONG_VERSION_NUMBER|HTTP_REQUEST/.test(`${code} ${message}`);
    return {
      kind: 'tls',
      title: isPlain
        ? `${host} answered, but not with TLS.`
        : `A secure connection to ${host} could not be set up.`,
      detail,
      hints: isPlain
        ? ['The server may expect http:// instead of https://.', 'Check the port number.']
        : ['The server may need a client certificate, which you can add in Settings.'],
    };
  }
  if (code.startsWith('HPE_') || (error as Error | null)?.name === 'HTTPParserError') {
    return {
      kind: 'network',
      title: `${host} did not answer with valid HTTP.`,
      detail,
      hints: ['Check that the port belongs to a web server.', 'The server may expect https://.'],
    };
  }
  if (/^(Z_|ERR__?BROTLI|ERR_BROTLI|ZSTD_)/.test(code)) {
    return {
      kind: 'network',
      title: 'The response could not be decompressed.',
      detail,
      hints: ['Add the header “Accept-Encoding: identity” to ask for an uncompressed response.'],
    };
  }
  return { kind: 'network', title: 'The request could not be completed.', detail, hints: [] };
}
