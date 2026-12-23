import { payloadsOf } from './realtime/request.ts';
import type { HeaderList } from './records.ts';
import type { RequestContent, RequestData, Row } from './requests.ts';
import { variablePattern } from './variables.ts';

/** Names what looks like a secret and where. Never holds the value itself. */
export type SecretPlace = string;

const secretName =
  /(?:^|[^a-z])(?:pass(?:word|wd|phrase)?|pwd|secret|token|api[-_ ]?key|private[-_ ]?key|access[-_ ]?key|credentials?|auth(?:orization)?|cookie|session[-_ ]?id|jwt)(?:$|[^a-z])/i;

/** Values that are secrets whatever they are called. */
const secretValue = new RegExp(
  [
    String.raw`\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]*`,
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    String.raw`\bgh[pousr]_\w{30,}`,
    String.raw`\bgithub_pat_\w{30,}`,
    String.raw`\bglpat-[\w-]{20,}`,
    String.raw`\bxox[abeoprs]-[\w-]{10,}`,
    String.raw`\b[sr]k_(?:live|test)_\w{16,}`,
    String.raw`\bsk-[\w-]{20,}`,
    String.raw`\bAIza[\w-]{35}`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
  ].join('|'),
);

/** What is left of a value after taking out variables and words that are not secret. */
const literalPart = (value: string) =>
  value
    .replace(variablePattern, '')
    .replace(/^\s*(?:basic|bearer|digest|token|apikey)(?=\s|$)/i, '')
    .trim();

/** Splits "apiKey" and "access_token" into words, so both are recognized. */
const asWords = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');

export const looksSecret = (name: string, value: string): boolean =>
  secretValue.test(value) || (secretName.test(asWords(name)) && literalPart(value).length >= 4);

/** Longer text is only checked this far, to stay quick. */
const MAX_TEXT = 1_000_000;

/** For text of any kind, such as a body or a document. */
export function hasSecretText(text: string): boolean {
  const checked = text.slice(0, MAX_TEXT);
  if (secretValue.test(checked)) return true;
  const pairs = /"([^"\\]{1,60})"\s*:\s*"([^"\\]{1,2000})"|([\w.-]{1,60})=([^&\s"'<>]{1,2000})/g;
  for (const [, key, value, name, plain] of checked.matchAll(pairs)) {
    if (looksSecret(key ?? name ?? '', value ?? plain ?? '')) return true;
  }
  return false;
}

const inRows = (what: string, rows: readonly Pick<Row, 'key' | 'value'>[]): SecretPlace[] =>
  rows.filter(({ key, value }) => looksSecret(key, value)).map(({ key }) => `${what} “${key}”`);

/** Secrets typed into code: `token = '…'`, `{ password: '…' }` and `set('token', '…')`. */
export function hasSecretInScript(source: string): boolean {
  const checked = source.slice(0, MAX_TEXT);
  if (hasSecretText(checked)) return true;
  const quoted = String.raw`(["'\x60])((?:(?!\2)[^\\\n]){1,2000})\2`;
  const named = new RegExp(String.raw`([\w$-]{1,60})["']?\]?\s*[:=,]\s*${quoted}`, 'g');
  for (const [, name = '', , value = ''] of checked.matchAll(named)) {
    if (looksSecret(name, value)) return true;
  }
  return false;
}

export const findInScripts = ({
  preRequestScript,
  testScript,
}: Pick<RequestContent, 'preRequestScript' | 'testScript'>): SecretPlace[] => [
  ...(hasSecretInScript(preRequestScript) ? ['Pre-request script'] : []),
  ...(hasSecretInScript(testScript) ? ['Test script'] : []),
];

/** Likely secrets in a request. Those in auth fields are always left out when sharing. */
export function findInRequest(request: RequestData): SecretPlace[] {
  const { url, headers, params, pathVariables, body, description } = request;
  const places = [
    ...inRows('Header', headers),
    ...inRows('Param', params),
    ...inRows('Path variable', pathVariables),
  ];
  const withoutQuery = url.split('?')[0] ?? '';
  const account = /^[a-z]+:\/\/[^/@\s]*:([^/@\s]+)@/i.exec(url)?.[1];
  if (secretValue.test(withoutQuery) || (account && literalPart(account) !== '')) {
    places.push('URL');
  }
  if (secretValue.test(description)) places.push('Description');
  switch (body.type) {
    case 'form-data':
    case 'urlencoded':
      places.push(...inRows('Body field', body.rows));
      break;
    case 'raw':
      if (hasSecretText(body.text)) places.push('Body');
      break;
    case 'graphql':
      if (hasSecretText(body.query) || hasSecretText(body.variables)) places.push('Body');
      break;
    case 'none':
    case 'binary':
  }
  for (const message of request.messages) {
    const isFound = payloadsOf(message).some((p) => p.format !== 'file' && hasSecretText(p.text));
    const properties = message.type === 'mqtt' ? message.properties.user : [];
    if (isFound || properties.some(({ key, value }) => looksSecret(key, value))) {
      places.push(`Message “${message.name}”`);
    }
  }
  const { connection } = request;
  if (connection.type === 'mqtt' && hasSecretText(connection.will.payload.text)) {
    places.push('Last will');
  }
  return places;
}

/** Set-Cookie is not listed, because its values are left out when sharing. */
export function findInResponse(headers: HeaderList, body: string): SecretPlace[] {
  const rows = headers
    .filter(([name]) => name.toLowerCase() !== 'set-cookie')
    .map(([key, value]) => ({ key, value }));
  return [...inRows('Response header', rows), ...(hasSecretText(body) ? ['Response body'] : [])];
}
