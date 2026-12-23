import { newRow, type PathVariable, type Row } from './requests.ts';

interface UrlParts {
  base: string;
  /** Undefined when there is no "?". */
  query: string | undefined;
  /** Includes the "#". */
  fragment: string;
}

export function splitUrl(url: string): UrlParts {
  const hash = url.indexOf('#');
  const fragment = hash < 0 ? '' : url.slice(hash);
  const rest = hash < 0 ? url : url.slice(0, hash);
  const mark = rest.indexOf('?');
  return mark < 0
    ? { base: rest, query: undefined, fragment }
    : { base: rest.slice(0, mark), query: rest.slice(mark + 1), fragment };
}

/**
 * Only characters that would change how the query is split are encoded, so the URL
 * stays readable. The rest is encoded when the request is sent.
 */
const encodeValue = (text: string) =>
  text.replace(/[&#]/g, (c) => encodeURIComponent(c)).replace(/\r?\n/g, '%0A');
const encodeKey = (text: string) => encodeValue(text).replace(/=/g, '%3D');

const segmentOf = (row: Row) => `${encodeKey(row.key)}=${encodeValue(row.value)}`;

function matches(row: Row, segment: string): boolean {
  return segmentOf(row) === segment || (row.value === '' && encodeKey(row.key) === segment);
}

function readSegment(segment: string): { key: string; value: string } {
  const equals = segment.indexOf('=');
  return equals < 0
    ? { key: segment, value: '' }
    : { key: segment.slice(0, equals), value: segment.slice(equals + 1) };
}

/** Rebuilds the URL after the params table changed. */
export function urlWithParams(url: string, rows: readonly Row[]): string {
  const { base, query, fragment } = splitUrl(url);
  // "?debug" and "?debug=" can mean different things to a server, so keep what was typed.
  const bare = new Set(query?.split('&').filter((s) => s !== '' && !s.includes('=')));
  const segments = rows
    .filter((row) => row.enabled && (row.key !== '' || row.value !== ''))
    .map((row) => {
      const key = encodeKey(row.key);
      return row.value === '' && bare.has(key) ? key : segmentOf(row);
    });
  return base + (segments.length > 0 ? `?${segments.join('&')}` : '') + fragment;
}

/**
 * Updates the params table after the URL changed. Disabled rows stay, and rows that
 * did not change keep their ID and description.
 */
export function paramsFromUrl(url: string, current: readonly Row[]): Row[] {
  // An empty row is not in the URL, so it cannot be matched to any part of it.
  const rows = current.filter((row) => !row.enabled || row.key !== '' || row.value !== '');
  const segments = (splitUrl(url).query ?? '').split('&').filter((s) => s !== '');
  const enabled = rows.filter((row) => row.enabled);

  const matching = (a: number, b: number) => {
    const row = enabled[a];
    const segment = segments[b];
    return row !== undefined && segment !== undefined && matches(row, segment);
  };
  const shortest = Math.min(enabled.length, segments.length);
  let start = 0;
  while (start < shortest && matching(start, start)) start++;
  let end = 0;
  while (end < shortest - start && matching(enabled.length - 1 - end, segments.length - 1 - end)) {
    end++;
  }

  const middle = enabled.slice(start, enabled.length - end);
  const updated = segments.map((segment, index): Row => {
    if (index < start) return enabled[index] ?? newRow();
    if (index >= segments.length - end) {
      return enabled[enabled.length - (segments.length - index)] ?? newRow();
    }
    const { key, value } = readSegment(segment);
    const old = middle[index - start];
    return old ? { ...old, key, value } : newRow(key, value);
  });

  // Put disabled rows back after the same number of enabled rows as before.
  const result: Row[] = [];
  let next = 0;
  for (const row of rows) {
    if (!row.enabled) result.push(row);
    else if (next < updated.length) result.push(updated[next++] as Row);
  }
  return [...result, ...updated.slice(next)];
}

const pathVariablePattern = /\/:([A-Za-z_][\w-]*)/g;

/** Where the path starts, skipping "https://" so its slashes are not read as a path. */
function pathStart(base: string): number {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(base);
  const from = scheme ? scheme[0].length : 0;
  const slash = base.indexOf('/', from);
  return slash < 0 ? base.length : slash;
}

export function pathVariableNames(url: string): string[] {
  const { base } = splitUrl(url);
  const names = [...base.slice(pathStart(base)).matchAll(pathVariablePattern)].map((m) => m[1]);
  return [...new Set(names.filter((name) => name !== undefined))];
}

/** Matches the path variables to the URL, keeping values already filled in. */
export function pathVariablesFromUrl(
  url: string,
  current: readonly PathVariable[],
): PathVariable[] {
  const names = pathVariableNames(url);
  return names.map((key, index) => {
    const same = current.find((v) => v.key === key);
    if (same) return same;
    // While a name is being typed, the variable at the same place keeps its value.
    const renamed = names.length === current.length ? current[index] : undefined;
    if (renamed && !names.includes(renamed.key)) return { ...renamed, key };
    return { key, value: '', description: '' };
  });
}

export class UrlError extends Error {
  override name = 'UrlError';
}

/** Other schemes have ports that every library knows. */
const defaultMqttPorts: Readonly<Record<string, string>> = { 'mqtt:': '1883', 'mqtts:': '8883' };

/** Turns what was typed into the address to contact. */
export function resolveUrl(
  typed: string,
  pathVariables: readonly PathVariable[],
  kind: 'http' | 'ws' | 'socketio' | 'mqtt' = 'http',
): URL {
  const trimmed = typed.trim();
  if (trimmed === '') {
    throw new UrlError(
      kind === 'http' ? 'Enter a URL to send the request to.' : 'Enter a URL to connect to.',
    );
  }

  const { base, query } = splitUrl(trimmed);
  const start = pathStart(base);
  const path = base.slice(start).replace(pathVariablePattern, (_match, name: string) => {
    const value = pathVariables.find((v) => v.key === name)?.value ?? '';
    if (value === '') {
      throw new UrlError(`Enter a value for the path variable “${name}” in the Params tab.`);
    }
    return `/${encodeURIComponent(value)}`;
  });

  let address = base.slice(0, start) + path + (query === undefined ? '' : `?${query}`);
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(address)?.[1]?.toLowerCase();
  if (kind === 'socketio') {
    // Its handshake is HTTP, but some people know the address of their server as ws://.
    if (scheme === undefined) address = `http://${address}`;
    else if (/^wss?$/.test(scheme)) address = address.replace(/^ws/i, 'http');
    else if (!/^https?$/.test(scheme)) {
      throw new UrlError(
        `The URL starts with “${scheme}://”. Only http://, https://, ws:// and wss:// work here.`,
      );
    }
  } else if (scheme === undefined) address = `${kind}://${address}`;
  else if (kind === 'mqtt') {
    if (!/^(mqtt|ws)s?$/.test(scheme)) {
      throw new UrlError(
        `The URL starts with “${scheme}://”. Only mqtt://, mqtts://, ws:// and wss:// work here.`,
      );
    }
  }
  // A variable with the server's address is often shared with HTTP requests.
  else if (kind === 'ws' && /^https?$/.test(scheme)) address = address.replace(/^http/i, 'ws');
  else if (scheme !== kind && scheme !== `${kind}s`) {
    throw new UrlError(
      `The URL starts with “${scheme}://”. Only ${kind}:// and ${kind}s:// work here.`,
    );
  }

  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new UrlError('This URL is not valid. Check the host name and port.');
  }
  if (url.hostname === '') throw new UrlError('The URL has no host name.');
  if (url.port === '') url.port = defaultMqttPorts[url.protocol] ?? '';
  return url;
}
