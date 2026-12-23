import { emptyAuth, type Auth } from '../auth.ts';
import { looksSecret } from '../findSecrets.ts';
import { unsupportedCalls } from '../scripts.ts';
import type { HeaderList } from '../records.ts';
import { variableKeySchema } from '../records.ts';
import {
  emptyRequestData,
  newFormRow,
  newRow,
  type Body,
  type FormRow,
  type PathVariable,
  type RawLanguage,
  MAX_SCRIPT,
  type RequestData,
  type Row,
} from '../requests.ts';
import { paramsFromUrl, pathVariableNames, pathVariablesFromUrl, urlWithParams } from '../url.ts';
import { dynamicDescriptions } from '../variables.ts';
import { asFields, asList, asText, has, ImportError, Report, type Fields } from './report.ts';
import {
  fileNameOf,
  newVariable,
  noScripts,
  safeName,
  secretText,
  type ProjectTree,
  type Scripts,
  type Secrets,
  type TreeEnvironment,
  type TreeExample,
  type TreeItem,
  type TreeRequest,
  type TreeVariable,
} from './tree.ts';

const MAX_DEPTH = 50;

/** Has no meaning outside the app that made the file. */
const internal = ['id', '_postman_id', 'uid', 'updatedAt', 'createdAt', 'lastUpdatedBy'];
const known = (...names: string[]) => new Set([...internal, ...names]);
const inCollection = known('info', 'item', 'auth', 'event', 'variable', 'protocolProfileBehavior');
const inItem = known(
  ...['name', 'description', 'request', 'response', 'event', 'item', 'auth', 'variable'],
  ...['protocolProfileBehavior', '_postman_isSubFolder'],
);
const inRequest = known('method', 'url', 'header', 'body', 'auth', 'description');
const inBody = known(
  ...['mode', 'raw', 'urlencoded', 'formdata', 'file', 'graphql', 'options', 'disabled'],
);
const inResponse = known(
  ...['name', 'originalRequest', 'status', 'code', 'header', 'body'],
  ...['_postman_previewlanguage', '_postman_previewtype', 'responseTime', 'cookie', 'timings'],
);

/** Descriptions are text, or an object with the text and its format. */
const describe = (value: unknown): string =>
  typeof value === 'string' ? value : asText(asFields(value)['content']);

export function isPostmanCollection(source: Fields): boolean {
  const schema = asText(asFields(source['info'])['schema']);
  return schema.includes('/collection/') || (has(source['info']) && Array.isArray(source['item']));
}

export const isPostmanEnvironment = (source: Fields): boolean =>
  Array.isArray(source['values']) &&
  ('_postman_variable_scope' in source || typeof source['name'] === 'string');

export function readPostmanCollection(
  source: Fields,
  secrets: Secrets,
  report: Report,
): ProjectTree {
  const info = asFields(source['info']);
  const version = /\/collection\/v(\d+(?:\.\d+)*)/.exec(asText(info['schema']))?.[1];
  if (version !== undefined && !version.startsWith('2.1')) {
    throw new ImportError(
      `This collection uses format ${version}. Export it again as “Collection v2.1”, then import that file.`,
    );
  }
  report.unknown(source, inCollection);
  const reader = new CollectionReader(secrets, report);
  const tree: ProjectTree = {
    name: safeName(info['name'], 'Imported collection'),
    description: describe(info['description']),
    auth: reader.auth(source['auth'], emptyAuth.none, ''),
    scripts: reader.scripts(source['event'], ''),
    variables: reader.variables(source['variable'], ''),
    environments: [],
    items: reader.items(source['item'], '', 0),
    documents: [],
  };
  if (has(source['protocolProfileBehavior'])) {
    report.skipped('Request settings of the whole collection. Set them on each request.');
  }
  return tree;
}

export function readPostmanEnvironment(
  source: Fields,
  report: Report,
): { environment: TreeEnvironment; isGlobal: boolean } {
  const isGlobal = source['_postman_variable_scope'] === 'globals';
  const name = safeName(source['name'], 'Imported environment');
  const reader = new CollectionReader(new Map(), report);
  return { environment: { name, variables: reader.variables(source['values'], name) }, isGlobal };
}

const unknownDynamic = /\{\{(\$[^{}]+)\}\}/g;

class CollectionReader {
  readonly #secrets: Secrets;
  readonly #report: Report;

  constructor(secrets: Secrets, report: Report) {
    this.#secrets = secrets;
    this.#report = report;
  }

  items(source: unknown, place: string, depth: number): TreeItem[] {
    if (depth > MAX_DEPTH) {
      this.#report.skipped(`Folders more than ${MAX_DEPTH} levels deep.`, place);
      return [];
    }
    return asList(source).flatMap((entry): TreeItem[] => {
      const item = asFields(entry);
      const isFolder = Array.isArray(item['item']);
      if (!isFolder && !has(item['request'])) {
        this.#report.skipped('An entry that is neither a folder nor a request.', place);
        return [];
      }
      const name = safeName(item['name'], isFolder ? 'Untitled folder' : 'Untitled request');
      const here = place === '' ? name : `${place} / ${name}`;
      if (typeof item['name'] === 'string' && [...item['name'].trim()].length > 100) {
        this.#report.changed('The name was longer than 100 characters, so it was cut.', here);
      }
      this.#report.unknown(item, inItem, here);
      if (has(item['variable'])) {
        this.#report.skipped('Variables of a folder or request. Add them to the project.', here);
      }
      const scripts = this.scripts(item['event'], here);
      if (!isFolder) return [this.#request(item, name, scripts, here)];
      if (has(item['protocolProfileBehavior'])) {
        this.#report.skipped('Request settings of a folder. Set them on each request.', here);
      }
      return [
        {
          type: 'folder',
          name,
          description: describe(item['description']),
          auth: this.auth(item['auth'], emptyAuth.inherit, here),
          scripts,
          items: this.items(item['item'], here, depth + 1),
        },
      ];
    });
  }

  #request(item: Fields, name: string, scripts: Scripts, here: string): TreeRequest {
    const content = this.#content(item['request'], here);
    if (content.description === '') content.description = describe(item['description']);
    this.#settings(asFields(item['protocolProfileBehavior']), content, here);
    const examples = asList(item['response']).flatMap((response) =>
      this.#example(asFields(response), content, here),
    );
    return { type: 'request', id: crypto.randomUUID(), name, content, scripts, examples };
  }

  #settings(source: Fields, content: RequestData, here: string): void {
    const { followRedirects, strictSSL, disableBodyPruning, ...others } = source;
    // This app always sends the body that was entered.
    void disableBodyPruning;
    content.settings = {
      ...content.settings,
      ...(typeof followRedirects === 'boolean' && { followRedirects }),
      ...(typeof strictSSL === 'boolean' && { verifyTls: strictSSL }),
    };
    for (const setting of Object.keys(others)) {
      this.#report.skipped(`The request setting “${setting.slice(0, 60)}”.`, here);
    }
  }

  #content(source: unknown, here: string): RequestData {
    // A request can be just its URL.
    const request = typeof source === 'string' ? { url: source } : asFields(source);
    this.#report.unknown(request, inRequest, here);
    const content: RequestData = {
      ...emptyRequestData(),
      ...this.#url(request['url'], here),
      method: (asText(request['method']) || 'GET').toUpperCase(),
      headers: this.#headers(request['header']),
      body: this.#body(request['body'], here),
      auth: this.auth(request['auth'], emptyAuth.inherit, here),
      description: describe(request['description']),
    };
    const { description, ...used } = content;
    void description;
    for (const [, dynamic] of JSON.stringify(used).matchAll(unknownDynamic)) {
      if (dynamic && !Object.hasOwn(dynamicDescriptions, dynamic.trim())) {
        this.#report.todo(
          `“{{${dynamic}}}” is not available. Use a variable, or {{$guid}}, {{$timestamp}} or {{$randomInt}}.`,
          here,
        );
      }
    }
    return content;
  }

  #url(source: unknown, here: string): Pick<RequestData, 'url' | 'params' | 'pathVariables'> {
    const parts = typeof source === 'string' ? { raw: source } : asFields(source);
    let url = asText(parts['raw']).trim() || this.#join(parts);
    let params = paramsFromUrl(url, []);
    if (Array.isArray(parts['query'])) {
      params = this.#rows(parts['query']);
      url = urlWithParams(url, params);
    }
    const values = asList(parts['variable']).map((entry): PathVariable => {
      const variable = asFields(entry);
      const key = asText(variable['key'] ?? variable['id']);
      const { value, description } = variable;
      return { key, value: asText(value), description: describe(description) };
    });
    const names = pathVariableNames(url);
    for (const { key } of values) {
      if (key !== '' && !names.includes(key)) {
        this.#report.skipped(`The path variable “${key}”, because the URL does not use it.`, here);
      }
    }
    return { url, params, pathVariables: pathVariablesFromUrl(url, values) };
  }

  #join(parts: Fields): string {
    const joined = (value: unknown, by: string) =>
      Array.isArray(value) ? value.map(asText).join(by) : asText(value);
    const host = joined(parts['host'], '.');
    if (host === '') return '';
    const segments = asList(parts['path']).map((segment) =>
      typeof segment === 'string' ? segment : asText(asFields(segment)['value']),
    );
    const path = Array.isArray(parts['path']) ? segments.join('/') : asText(parts['path']);
    const protocol = asText(parts['protocol']);
    return [
      protocol === '' ? '' : `${protocol.replace(/:?\/*$/, '')}://`,
      host,
      has(parts['port']) ? `:${asText(parts['port'])}` : '',
      path === '' ? '' : `/${path.replace(/^\//, '')}`,
      has(parts['hash']) ? `#${asText(parts['hash'])}` : '',
    ].join('');
  }

  #rows(source: unknown): Row[] {
    return asList(source).map((entry) => {
      const { key, value, disabled, description } = asFields(entry);
      return {
        ...newRow(asText(key), asText(value)),
        enabled: disabled !== true,
        description: describe(description),
      };
    });
  }

  #headers(source: unknown): Row[] {
    if (typeof source !== 'string') return this.#rows(source);
    return source
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const colon = line.indexOf(':');
        return colon < 0
          ? newRow(line.trim())
          : newRow(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
      });
  }

  #body(source: unknown, here: string): Body {
    const body = asFields(source);
    if (!has(body['mode'])) return { type: 'none' };
    this.#report.unknown(body, inBody, here);
    if (body['disabled'] === true) {
      this.#report.skipped('A body that was turned off.', here);
      return { type: 'none' };
    }
    switch (body['mode']) {
      case 'raw': {
        const text = asText(body['raw']);
        const language = asFields(asFields(body['options'])['raw'])['language'];
        return { type: 'raw', language: languageOf(language, text), text };
      }
      case 'urlencoded':
        return typeof body['urlencoded'] === 'string'
          ? { type: 'urlencoded', rows: paramsFromUrl(`?${body['urlencoded']}`, []) }
          : { type: 'urlencoded', rows: this.#rows(body['urlencoded']) };
      case 'formdata':
        return {
          type: 'form-data',
          rows: asList(body['formdata']).flatMap((entry) => this.#formRow(asFields(entry), here)),
        };
      case 'file': {
        const file = asFields(body['file']);
        if (has(file['content'])) {
          this.#report.skipped('File contents kept inside the collection.', here);
        }
        const path = asText(file['src']);
        return { type: 'binary', file: path === '' ? null : this.#file(path, here) };
      }
      case 'graphql': {
        const graphql = asFields(body['graphql']);
        const { variables } = graphql;
        if (has(graphql['operationName'])) {
          this.#report.skipped('The GraphQL operation name.', here);
        }
        return {
          type: 'graphql',
          query: asText(graphql['query']),
          variables:
            typeof variables === 'string'
              ? variables
              : has(variables)
                ? JSON.stringify(variables, null, 2)
                : '',
        };
      }
      default:
        this.#report.skipped(`A body of the kind “${asText(body['mode']).slice(0, 60)}”.`, here);
        return { type: 'none' };
    }
  }

  #formRow(source: Fields, here: string): FormRow[] {
    const { key, value, disabled, description, contentType } = source;
    if (has(contentType)) {
      this.#report.skipped('The content type of a single form field.', here);
    }
    const base = {
      ...newFormRow(asText(key), asText(value)),
      enabled: disabled !== true,
      description: describe(description),
    };
    if (source['type'] !== 'file') return [base];
    const paths = (Array.isArray(source['src']) ? source['src'] : [source['src']])
      .map(asText)
      .filter((path) => path !== '');
    if (paths.length === 0) return [{ ...base, value: '', kind: 'file' }];
    return paths.map((path) => ({
      ...base,
      id: crypto.randomUUID(),
      value: '',
      kind: 'file',
      file: this.#file(path, here),
    }));
  }

  #file(path: string, here: string) {
    const fileName = fileNameOf(path);
    this.#report.todo(`Choose the file “${fileName}” again. Only its name was imported.`, here);
    return { fileId: crypto.randomUUID(), fileName };
  }

  #example(source: Fields, content: RequestData, here: string): TreeExample[] {
    const name = safeName(source['name'], 'Example');
    const place = `${here} / ${name}`;
    this.#report.unknown(source, inResponse, place);
    const headers = this.#headers(source['header']).map(({ key, value }): HeaderList[number] => [
      key,
      value,
    ]);
    const code = Number(source['code']);
    if (!Number.isInteger(code)) {
      this.#report.changed('The example has no status code, so 200 was used.', place);
    }
    return [
      {
        name,
        request: has(source['originalRequest'])
          ? { ...this.#content(source['originalRequest'], place), auth: emptyAuth.inherit }
          : { ...content, auth: emptyAuth.inherit },
        status: Number.isInteger(code) ? code : 200,
        statusText: asText(source['status']),
        headers,
        body: toBase64(asText(source['body'])),
      },
    ];
  }

  scripts(source: unknown, here: string): Scripts {
    const scripts = { ...noScripts };
    for (const entry of asList(source)) {
      const event = asFields(entry);
      const script = asFields(event['script']);
      const { exec } = script;
      const text = Array.isArray(exec) ? exec.map(asText).join('\n') : asText(exec);
      if (has(script['src'])) this.#report.skipped('A script kept in a separate file.', here);
      if (text.trim() === '') continue;
      const field = event['listen'] === 'prerequest' ? 'preRequest' : 'test';
      if (event['listen'] !== 'prerequest' && event['listen'] !== 'test') {
        this.#report.skipped(`A script for “${asText(event['listen']).slice(0, 60)}”.`, here);
        continue;
      }
      const all = scripts[field] === '' ? text : `${scripts[field]}\n\n${text}`;
      if (all.length > MAX_SCRIPT) {
        this.#report.skipped('A script with more than 1 million characters.', here);
        continue;
      }
      scripts[field] = all;
      const calls = unsupportedCalls(text);
      if (calls.length > 0) {
        this.#report.changed(
          `Scripts use ${calls.join(', ')}, which does not work here. They stop there with an error.`,
          here,
        );
      }
    }
    return scripts;
  }

  variables(source: unknown, here: string): TreeVariable[] {
    return asList(source).flatMap((entry): TreeVariable[] => {
      const variable = asFields(entry);
      const name = asText(variable['key'] ?? variable['id']).trim();
      const key = variableKeySchema.safeParse(name);
      if (name === '' || !key.success) {
        this.#report.skipped(
          `The variable “${name.slice(0, 60)}”, because its name cannot be used here.`,
          here,
        );
        return [];
      }
      const value = asText(variable['value']);
      const isSecret = variable['type'] === 'secret';
      if (value.length > 1_000_000) {
        this.#report.skipped(`The value of “${name}”, because it is too long.`, here);
        return [newVariable(key.data)];
      }
      if (has(variable['description'])) {
        this.#report.skipped('Descriptions of variables.', here);
      }
      if (!isSecret && looksSecret(name, value)) {
        this.#report.todo(`“${name}” looks like a secret. Click its lock to protect it.`, here);
      }
      const isOff = variable['enabled'] === false || variable['disabled'] === true;
      return [{ ...newVariable(key.data, value, isSecret), enabled: !isOff }];
    });
  }

  auth(source: unknown, missing: Auth, here: string): Auth {
    const auth = asFields(source);
    const type = asText(auth['type']);
    if (type === '') return missing;
    if (type === 'noauth') return emptyAuth.none;
    const details = auth[type];
    // Version 2.1 keeps settings as a list of keys and values.
    const values: Fields = Array.isArray(details)
      ? Object.fromEntries(details.map((d) => [asText(asFields(d)['key']), asFields(d)['value']]))
      : asFields(details);
    const get = (key: string) => asText(values[key]);
    const secret = (key: string) => secretText(get(key), this.#secrets);
    switch (type) {
      case 'basic':
        return { type, username: get('username'), password: secret('password') };
      case 'bearer':
        return { type, token: secret('token') };
      case 'apikey':
        return {
          type,
          key: get('key'),
          value: secret('value'),
          in: get('in') === 'query' ? 'query' : 'header',
        };
      case 'oauth2':
        return this.#oauth2(values, here);
      default:
        this.#report.skipped(`Auth of the kind “${type.slice(0, 60)}” is not supported.`, here);
        return emptyAuth.none;
    }
  }

  #oauth2(values: Fields, here: string): Auth {
    const get = (key: string) => asText(values[key]);
    const grants = {
      client_credentials: 'client_credentials',
      authorization_code: 'authorization_code',
      authorization_code_with_pkce: 'authorization_code',
    } as const;
    const named = get('grant_type');
    const grant = Object.hasOwn(grants, named) ? grants[named as keyof typeof grants] : undefined;
    if (!grant) {
      if (has(values['accessToken'])) {
        this.#report.changed('OAuth 2.0 with a fixed token is now a bearer token.', here);
        return { type: 'bearer', token: secretText(get('accessToken'), this.#secrets) };
      }
      this.#report.skipped(
        named === ''
          ? 'OAuth 2.0 without a grant type.'
          : `The OAuth 2.0 grant type “${named.slice(0, 60)}” is not supported.`,
        here,
      );
      return emptyAuth.none;
    }
    if (has(values['accessToken'])) {
      this.#report.todo('Get a new OAuth 2.0 token. The saved one was not imported.', here);
    }
    if (values['addTokenTo'] === 'queryParams') {
      this.#report.changed('The OAuth 2.0 token is sent in a header, not in the URL.', here);
    }
    const prefix = get('headerPrefix').trim();
    if (prefix !== '' && prefix !== 'Bearer') {
      this.#report.changed('The OAuth 2.0 token is sent with the prefix “Bearer”.', here);
    }
    let { redirectUri } = emptyAuth.oauth2;
    const redirect = get('redirect_uri');
    if (/^http:\/\/(?:127\.0\.0\.1|localhost)[:/]/.test(redirect)) redirectUri = redirect;
    else if (grant === 'authorization_code') {
      this.#report.todo(
        `Register ${redirectUri} as a redirect address with the OAuth 2.0 server.`,
        here,
      );
    }
    return {
      type: 'oauth2',
      grant,
      authUrl: get('authUrl'),
      tokenUrl: get('accessTokenUrl'),
      clientId: get('clientId'),
      clientSecret: secretText(get('clientSecret'), this.#secrets),
      scope: get('scope'),
      clientAuth: get('client_authentication') === 'body' ? 'body' : 'header',
      redirectUri,
    };
  }
}

function languageOf(name: unknown, text: string): RawLanguage {
  const languages: RawLanguage[] = ['json', 'xml', 'html', 'text', 'javascript'];
  const found = languages.find((language) => language === name);
  if (found) return found;
  return /^\s*[[{]/.test(text) ? 'json' : 'text';
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Undefined if it is not text. */
export function textFromBase64(base64: string): string | undefined {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
