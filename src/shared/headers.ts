import type { HeaderList } from './records.ts';
import { newRow, type Row } from './requests.ts';

/** Turns rows into text for bulk editing. Disabled rows start with "//". */
export const rowsToText = (rows: readonly Row[]): string =>
  rows
    .filter((row) => row.key !== '' || row.value !== '')
    .map((row) => `${row.enabled ? '' : '// '}${row.key}: ${row.value}`)
    .join('\n');

/** Reads bulk-edited text. Rows whose name is unchanged keep their ID and description. */
export function textToRows(text: string, previous: readonly Row[] = []): Row[] {
  const unused = [...previous];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const enabled = !line.startsWith('//');
      const content = enabled ? line : line.slice(2).trim();
      const colon = content.indexOf(':');
      const key = (colon < 0 ? content : content.slice(0, colon)).trim();
      const value = colon < 0 ? '' : content.slice(colon + 1).trim();
      const at = unused.findIndex((row) => row.key === key);
      const [old] = at < 0 ? [] : unused.splice(at, 1);
      return { ...(old ?? newRow()), key, value, enabled };
    });
}

export const headerValue = (headers: HeaderList, name: string): string | undefined =>
  headers.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

export interface ResponseCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

/** Reads Set-Cookie headers for display. */
export function responseCookies(headers: HeaderList): ResponseCookie[] {
  return headers
    .filter(([name]) => name.toLowerCase() === 'set-cookie')
    .map(([, header]) => {
      const [pair = '', ...attributes] = header.split(';');
      const equals = pair.indexOf('=');
      const found = new Map(
        attributes.map((attribute) => {
          const at = attribute.indexOf('=');
          return at < 0
            ? [attribute.trim().toLowerCase(), '']
            : [attribute.slice(0, at).trim().toLowerCase(), attribute.slice(at + 1).trim()];
        }),
      );
      const maxAge = found.get('max-age');
      return {
        name: equals < 0 ? '' : pair.slice(0, equals).trim(),
        value: pair.slice(equals + 1).trim(),
        domain: found.get('domain') ?? '',
        path: found.get('path') ?? '',
        // Max-Age wins over Expires.
        expires: maxAge ? `After ${maxAge} seconds` : (found.get('expires') ?? 'Session'),
        httpOnly: found.has('httponly'),
        secure: found.has('secure'),
        sameSite: found.get('samesite') ?? '',
      };
    });
}

export const commonHeaders = [
  ...['Accept', 'Accept-Encoding', 'Accept-Language', 'Authorization', 'Cache-Control'],
  ...['Content-Disposition', 'Content-Encoding', 'Content-Language', 'Content-Type', 'Cookie'],
  ...['Date', 'ETag', 'Forwarded', 'From', 'Host', 'If-Match', 'If-Modified-Since'],
  ...['If-None-Match', 'If-Range', 'If-Unmodified-Since', 'Idempotency-Key', 'Origin', 'Pragma'],
  ...['Prefer', 'Range', 'Referer', 'User-Agent', 'X-Api-Key', 'X-Correlation-ID', 'X-CSRF-Token'],
  ...['X-Forwarded-For', 'X-Forwarded-Host', 'X-Forwarded-Proto', 'X-Request-ID'],
  'X-Requested-With',
] as const;

const mediaTypes = [
  ...['application/json', 'application/xml', 'application/x-www-form-urlencoded'],
  ...['application/octet-stream', 'multipart/form-data', 'text/plain', 'text/html', 'text/csv'],
];

export const commonHeaderValues: Record<string, readonly string[]> = {
  accept: ['*/*', ...mediaTypes],
  'accept-encoding': ['gzip, deflate, br, zstd', 'gzip', 'identity'],
  'cache-control': ['no-cache', 'no-store', 'max-age=0'],
  'content-type': mediaTypes,
};
