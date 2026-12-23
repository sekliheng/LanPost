import { emptyAuth, type Auth, type SecretText } from '../auth.ts';
import {
  emptyRequest,
  newFormRow,
  newRow,
  type Body,
  type PathVariable,
  type RequestContent,
  type Row,
} from '../requests.ts';
import { pathVariablesFromUrl, urlWithParams } from '../url.ts';
import { toBase64 } from './postmanImport.ts';
import { asFields, asList, asText, has, ImportError, type Fields, type Report } from './report.ts';
import {
  newVariable,
  noScripts,
  safeName,
  type ProjectTree,
  type TreeExample,
  type TreeFolder,
  type TreeRequest,
  type TreeVariable,
} from './tree.ts';

const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace', 'query'];
const MAX_DEPTH = 12;
/** Stops descriptions that refer to themselves from growing without end. */
const MAX_NODES = 5_000;

export const isOpenApi = (source: Fields): boolean => 'openapi' in source || 'swagger' in source;

export function readOpenApi(source: Fields, report: Report): ProjectTree {
  const version = asText(source['openapi']);
  if (!/^3(?:\.|$)/.test(version)) {
    throw new ImportError(
      `Only OpenAPI 3 can be imported, and this file uses version ${version || asText(source['swagger']) || 'unknown'}. Convert it to OpenAPI 3 first.`,
    );
  }
  return new OpenApiReader(source, report).read();
}

/** A name for a variable, made from any text. */
const variableName = (text: string, fallback: string) =>
  text
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[_$]+|_+$/g, '')
    .slice(0, 100) || fallback;

class OpenApiReader {
  readonly #source: Fields;
  readonly #report: Report;
  readonly #variables = new Map<string, TreeVariable>();
  #nodes = 0;

  constructor(source: Fields, report: Report) {
    this.#source = source;
    this.#report = report;
  }

  read(): ProjectTree {
    const source = this.#source;
    const report = this.#report;
    const info = asFields(source['info']);
    const environments = this.#servers();
    const auth = this.#auth(source['security'], emptyAuth.none, '');

    const folders = new Map<string, TreeFolder>();
    const items: ProjectTree['items'] = [];
    const folderFor = (tag: string, description = '') => {
      let folder = folders.get(tag);
      if (!folder) {
        const base = { type: 'folder', description, auth: emptyAuth.inherit } as const;
        folder = { ...base, name: safeName(tag, 'Untitled folder'), scripts: noScripts, items: [] };
        folders.set(tag, folder);
      }
      return folder;
    };
    for (const entry of asList(source['tags'])) {
      const { name, description } = asFields(entry);
      if (has(name)) folderFor(asText(name), asText(description));
    }

    for (const [path, entry] of Object.entries(asFields(source['paths']))) {
      if (path.startsWith('x-')) continue;
      const item = this.#resolve(entry, path);
      for (const method of methods) {
        if (!has(item[method])) continue;
        const operation = asFields(item[method]);
        const request = this.#request(path, method, item, operation);
        const tags = asList(operation['tags']).map(asText);
        const [tag] = tags;
        if (tags.length > 1) {
          report.changed(
            'It has several tags, and is in the folder of the first one.',
            request.name,
          );
        }
        (tag ? folderFor(tag).items : items).push(request);
      }
      if (has(item['additionalOperations'])) report.skipped('Operations with other methods.', path);
    }
    if (has(source['webhooks'])) report.skipped('Webhooks, because the API sends these itself.');
    if (has(source['externalDocs'])) report.skipped('Links to other documentation.');
    if (has(asFields(source['components'])['schemas'])) {
      report.changed('Schemas are only used to make example bodies. Their rules are not kept.');
    }

    const notes = [asText(info['description']) || asText(info['summary'])];
    if (has(info['version'])) notes.push(`Version ${asText(info['version'])}`);
    return {
      name: safeName(info['title'], 'Imported API'),
      description: notes.filter((note) => note !== '').join('\n\n'),
      auth,
      scripts: noScripts,
      variables: [...this.#variables.values()],
      environments,
      items: [...[...folders.values()].filter((f) => f.items.length > 0), ...items],
      documents: [],
    };
  }

  /** The first server is the default. If there are more, each gets an environment. */
  #servers(): ProjectTree['environments'] {
    const report = this.#report;
    const servers = asList(this.#source['servers']).map((entry) => {
      const server = asFields(entry);
      const variables = asFields(server['variables']);
      let url = asText(server['url']).trim();
      url = url.replace(/\{([^{}]+)\}/g, (all, name: string) => {
        const variable = asFields(variables[name]);
        if (!has(variable['default'])) return all;
        if (has(variable['enum'])) {
          report.changed(`The server address uses “${name}” = ${asText(variable['default'])}.`);
        }
        return asText(variable['default']);
      });
      if (!/^https?:\/\//i.test(url)) {
        report.todo('The file has no full server address. Enter yours in the variable “baseUrl”.');
        url = `http://localhost${url === '' || url.startsWith('/') ? '' : '/'}${url}`;
      }
      return { name: asText(server['description']) || url, url: url.replace(/\/+$/, '') };
    });
    if (servers.length === 0) {
      report.todo('The file has no full server address. Enter yours in the variable “baseUrl”.');
    }
    this.#define('baseUrl', servers[0]?.url ?? 'http://localhost');
    if (servers.length < 2) return [];
    return servers.map(({ name, url }) => ({
      name: safeName(name, 'Server'),
      variables: [newVariable('baseUrl', url)],
    }));
  }

  #define(key: string, value = '', isSecret = false): string {
    if (!this.#variables.has(key)) this.#variables.set(key, newVariable(key, value, isSecret));
    return `{{${key}}}`;
  }

  /** Follows a reference inside the file. Others would need the internet or other files. */
  #resolve(value: unknown, place: string): Fields {
    let current = asFields(value);
    for (let i = 0; i < 20 && typeof current['$ref'] === 'string'; i++) {
      const ref = current['$ref'];
      const target = ref.startsWith('#/') ? this.#find(ref) : undefined;
      if (target === undefined) {
        this.#report.skipped(`“${ref.slice(0, 120)}” is not in this file.`, place);
        return {};
      }
      const { $ref: _, ...siblings } = current;
      void _;
      current = { ...asFields(target), ...siblings };
    }
    return typeof current['$ref'] === 'string' ? {} : current;
  }

  #find(ref: string): unknown {
    let found: unknown = this.#source;
    for (const part of ref.slice(2).split('/')) {
      let key = part;
      try {
        key = decodeURIComponent(part);
      } catch {
        // It is used as it is written.
      }
      key = key.replace(/~1/g, '/').replace(/~0/g, '~');
      if (typeof found !== 'object' || found === null || !Object.hasOwn(found, key)) {
        return undefined;
      }
      found = (found as Fields)[key];
    }
    return found;
  }

  #request(path: string, method: string, item: Fields, operation: Fields): TreeRequest {
    const report = this.#report;
    const fallback = `${method.toUpperCase()} ${path}`;
    const name = safeName(operation['summary'] ?? operation['operationId'], fallback);
    const parameters = new Map<string, Fields>();
    for (const entry of [...asList(item['parameters']), ...asList(operation['parameters'])]) {
      const parameter = this.#resolve(entry, name);
      if (has(parameter['name'])) {
        parameters.set(`${asText(parameter['in'])} ${asText(parameter['name'])}`, parameter);
      }
    }

    const params: Row[] = [];
    const headers: Row[] = [];
    const cookies: string[] = [];
    const inPath: PathVariable[] = [];
    for (const parameter of parameters.values()) {
      const key = asText(parameter['name']);
      const value = this.#parameterValue(parameter);
      const description = asText(parameter['description']);
      const isRequired = parameter['required'] === true;
      const row = (text: string): Row => ({
        ...newRow(key, text),
        enabled: isRequired,
        description,
      });
      switch (parameter['in']) {
        case 'query': {
          const isRepeated = Array.isArray(value) && parameter['explode'] !== false;
          const values = isRepeated ? value.map(asText) : [listText(value)];
          params.push(...(values.length > 0 ? values : ['']).map(row));
          break;
        }
        case 'header':
          // The specification says these are set in other places.
          if (!/^(?:accept|content-type|authorization)$/i.test(key))
            headers.push(row(listText(value)));
          break;
        case 'cookie':
          if (isRequired) cookies.push(`${key}=${listText(value)}`);
          else report.skipped(`The optional cookie “${key}”.`, name);
          break;
        case 'path':
          inPath.push({ key, value: listText(value), description });
          break;
        default:
          report.skipped(`The parameter “${key}” in “${asText(parameter['in'])}”.`, name);
      }
    }
    if (cookies.length > 0) headers.push(newRow('Cookie', cookies.join('; ')));

    const url = urlWithParams(`{{baseUrl}}${this.#path(path, inPath, name)}`, params);
    const body = this.#body(operation['requestBody'], headers, name);
    const notes = [asText(operation['description'])];
    if (operation['deprecated'] === true) notes.unshift('**Deprecated.**');
    if (has(operation['callbacks']))
      report.skipped('Callbacks, because the API sends these itself.', name);
    if (has(operation['servers']) || has(item['servers'])) {
      report.skipped('A server address for this request only.', name);
    }
    const content: RequestContent = {
      ...emptyRequest(),
      description: notes.filter((note) => note !== '').join('\n\n'),
      method: method.toUpperCase(),
      url,
      params,
      pathVariables: pathVariablesFromUrl(url, inPath),
      headers,
      body,
      auth:
        operation['security'] === undefined
          ? emptyAuth.inherit
          : this.#auth(operation['security'], emptyAuth.none, name),
    };
    const examples = this.#examples(asFields(operation['responses']), content, name);
    return {
      type: 'request',
      id: crypto.randomUUID(),
      name,
      content,
      scripts: noScripts,
      examples,
    };
  }

  /** "/users/{id}" as "/users/:id". Where that is not possible, it uses a variable. */
  #path(path: string, values: readonly PathVariable[], place: string): string {
    return path.replace(
      /(^|\/)?\{([^{}]+)\}/g,
      (_all, slash: string | undefined, name: string, at: number, whole: string) => {
        const after = whole[at + (slash ?? '').length + name.length + 2] ?? '';
        if (slash !== undefined && /^[A-Za-z_][\w-]*$/.test(name) && !/[\w-]/.test(after)) {
          return `${slash}:${name}`;
        }
        const value = values.find((v) => v.key === name)?.value ?? '';
        this.#report.changed(`“${name}” in the path is a project variable.`, place);
        return (slash ?? '') + this.#define(variableName(name, 'value'), value);
      },
    );
  }

  #parameterValue(parameter: Fields): unknown {
    const [content] = Object.values(asFields(parameter['content']));
    const media = content === undefined ? parameter : asFields(content);
    const example = this.#exampleOf(media);
    if (example !== undefined) return example;
    const schema = this.#resolve(media['schema'], '');
    const { example: single, default: standard, examples, enum: choices, const: only } = schema;
    // A made-up value would be sent by mistake, so only what the file says is used.
    return single ?? standard ?? asList(examples)[0] ?? only ?? asList(choices)[0] ?? '';
  }

  /** The first example written in the file. */
  #exampleOf(media: Fields): unknown {
    if (media['example'] !== undefined) return media['example'];
    for (const entry of Object.values(asFields(media['examples']))) {
      const { value, dataValue, serializedValue } = this.#resolve(entry, '');
      const found = value ?? dataValue ?? serializedValue;
      if (found !== undefined) return found;
    }
    return undefined;
  }

  #sample(schema: unknown, place: string): unknown {
    this.#nodes = 0;
    return this.#fromSchema(schema, place, 0);
  }

  #fromSchema(value: unknown, place: string, depth: number): unknown {
    if (depth > MAX_DEPTH || ++this.#nodes > MAX_NODES) return null;
    const schema = this.#resolve(value, place);
    for (const key of ['example', 'default', 'const']) {
      if (schema[key] !== undefined) return schema[key];
    }
    const given = asList(schema['examples'])[0] ?? asList(schema['enum'])[0];
    if (given !== undefined) return given;

    const next = (part: unknown) => this.#fromSchema(part, place, depth + 1);
    const own = Object.entries(asFields(schema['properties'])).filter(
      ([, property]) => asFields(property)['readOnly'] !== true,
    );
    const object = Object.fromEntries(own.map(([key, property]) => [key, next(property)]));
    const parts = asList(schema['allOf']);
    if (parts.length > 0) {
      const all = parts.map(next);
      const isObject = own.length > 0 || all.some((part) => has(part) && typeof part === 'object');
      return isObject ? Object.assign({}, ...all.map(asFields), object) : all[0];
    }
    const [choice] = [...asList(schema['oneOf']), ...asList(schema['anyOf'])];
    if (choice !== undefined && own.length === 0) return next(choice);

    const types = [schema['type']].flat().filter((type) => type !== 'null');
    switch (types[0] ?? (own.length > 0 ? 'object' : has(schema['items']) ? 'array' : undefined)) {
      case 'object':
        return object;
      case 'array':
        return has(schema['items']) ? [next(schema['items'])] : [];
      case 'integer':
      case 'number':
        return typeof schema['minimum'] === 'number' ? schema['minimum'] : 0;
      case 'boolean':
        return true;
      case 'string':
        return textFor(asText(schema['format']));
      default:
        return null;
    }
  }

  #body(source: unknown, headers: Row[], place: string): Body {
    const body = this.#resolve(source, place);
    const kinds = Object.entries(asFields(body['content']));
    const find = (pattern: RegExp) => kinds.find(([type]) => pattern.test(type));
    const found =
      find(/[/+]json\b/i) ??
      find(/^application\/x-www-form-urlencoded/i) ??
      find(/^multipart\/form-data/i) ??
      find(/[/+]xml\b/i) ??
      find(/^text\//i) ??
      kinds[0];
    if (!found) return { type: 'none' };
    const [type, entry] = found;
    for (const [other] of kinds) {
      if (other !== type) this.#report.skipped(`The body as ${other}. It uses ${type}.`, place);
    }
    const media = this.#resolve(entry, place);
    const example = this.#exampleOf(media) ?? this.#sample(media['schema'], place);
    const text = (language: 'json' | 'xml' | 'html' | 'text' | 'javascript', own: string): Body => {
      if (type.toLowerCase() !== own) headers.push(newRow('Content-Type', type));
      const isText = typeof example === 'string' && language !== 'json';
      return {
        type: 'raw',
        language,
        text: isText ? example : example === null ? '' : JSON.stringify(example, null, 2),
      };
    };
    if (/[/+]json\b/i.test(type)) return text('json', 'application/json');
    if (/^application\/x-www-form-urlencoded/i.test(type)) {
      const rows = Object.entries(asFields(example)).map(([k, v]) => newRow(k, listText(v)));
      return { type: 'urlencoded', rows };
    }
    if (/^multipart\/form-data/i.test(type)) {
      const { properties } = this.#resolve(media['schema'], place);
      const names = new Set([
        ...Object.keys(asFields(properties)),
        ...Object.keys(asFields(example)),
      ]);
      const rows = [...names].map((key) => {
        const field = this.#resolve(asFields(properties)[key], place);
        const inner = field['type'] === 'array' ? this.#resolve(field['items'], place) : field;
        const isFile =
          /^(?:binary|base64)$/.test(asText(inner['format'])) || has(inner['contentMediaType']);
        const value = asFields(example)[key];
        return isFile
          ? { ...newFormRow(key), kind: 'file' as const }
          : newFormRow(key, value === null ? '' : listText(value));
      });
      return { type: 'form-data', rows };
    }
    if (/[/+]xml\b/i.test(type)) {
      if (typeof example !== 'string') {
        this.#report.todo('Write the XML body. The file has no example of it.', place);
        headers.push(
          ...(type.toLowerCase() === 'application/xml' ? [] : [newRow('Content-Type', type)]),
        );
        return { type: 'raw', language: 'xml', text: '' };
      }
      return text('xml', 'application/xml');
    }
    if (/^text\/html/i.test(type)) return text('html', 'text/html');
    if (/^text\//i.test(type)) return text('text', 'text/plain');
    headers.push(newRow('Content-Type', type));
    return { type: 'binary', file: null };
  }

  #examples(responses: Fields, content: RequestContent, place: string): TreeExample[] {
    const examples: TreeExample[] = [];
    for (const [code, entry] of Object.entries(responses)) {
      if (code.startsWith('x-')) continue;
      const response = this.#resolve(entry, place);
      const status = /^[1-5]\d\d$/.test(code) ? Number(code) : undefined;
      const [found] = Object.entries(asFields(response['content']));
      const example = found && this.#exampleOf(this.#resolve(found[1], place));
      if (status === undefined || !found || example === undefined) {
        this.#report.skipped('Responses that have no example or no exact status code.', place);
        continue;
      }
      const text = typeof example === 'string' ? example : JSON.stringify(example, null, 2);
      examples.push({
        name: safeName(response['description'], `Status ${status}`),
        request: { ...content, auth: emptyAuth.inherit },
        status,
        statusText: '',
        headers: [['Content-Type', found[0]]],
        body: toBase64(text),
      });
    }
    return examples;
  }

  #auth(source: unknown, missing: Auth, place: string): Auth {
    const options = asList(source).map(asFields);
    if (options.length === 0) return missing;
    // An empty entry means that auth is optional.
    const wanted = options.filter((option) => Object.keys(option).length > 0);
    const schemes = asFields(asFields(this.#source['components'])['securitySchemes']);
    for (const option of wanted) {
      const [name = '', ...more] = Object.keys(option);
      const scheme = this.#resolve(schemes[name], place);
      const scopes = asList(option[name]).map(asText);
      const auth = this.#scheme(name, scheme, scopes);
      if (!auth) continue;
      if (more.length > 0) {
        this.#report.skipped(`A second kind of auth: ${more.join(', ')}.`, place);
      }
      return auth;
    }
    for (const option of wanted) {
      const names = Object.keys(option).join(' and ');
      this.#report.skipped(`The auth “${names}” is not supported.`, place);
    }
    return emptyAuth.none;
  }

  /** Values are secret variables, which each person fills in on their own computer. */
  #scheme(name: string, scheme: Fields, scopes: string[]): Auth | undefined {
    const variable = (suffix = '', isSecret = true) => {
      const key = variableName(name, 'auth') + suffix;
      this.#report.todo(`Enter a value for the project variable “${key}”.`);
      return this.#define(key, '', isSecret);
    };
    const secret = (suffix = ''): SecretText => ({ text: variable(suffix), secretId: null });
    switch (scheme['type']) {
      case 'http': {
        const kind = asText(scheme['scheme']).toLowerCase();
        if (kind === 'basic') {
          return {
            type: 'basic',
            username: variable('_user', false),
            password: secret('_password'),
          };
        }
        return kind === 'bearer' ? { type: 'bearer', token: secret() } : undefined;
      }
      case 'apiKey': {
        const place = scheme['in'];
        if (place !== 'header' && place !== 'query') return undefined;
        return { type: 'apikey', key: asText(scheme['name']), value: secret(), in: place };
      }
      case 'oauth2': {
        const flows = asFields(scheme['flows']);
        const code = asFields(flows['authorizationCode']);
        const isCode = has(flows['authorizationCode']);
        if (!isCode && !has(flows['clientCredentials'])) return undefined;
        const flow = isCode ? code : asFields(flows['clientCredentials']);
        return {
          ...emptyAuth.oauth2,
          grant: isCode ? 'authorization_code' : 'client_credentials',
          authUrl: asText(flow['authorizationUrl']),
          tokenUrl: asText(flow['tokenUrl']),
          clientId: variable('_client_id', false),
          clientSecret: isCode ? emptyAuth.oauth2.clientSecret : secret('_client_secret'),
          scope: scopes.join(' '),
        };
      }
      default:
        return undefined;
    }
  }
}

/** Lists as "a,b", the way they are written in one parameter. */
const listText = (value: unknown): string =>
  Array.isArray(value) ? value.map(asText).join(',') : asText(value);

function textFor(format: string): string {
  switch (format) {
    case 'date':
      return '2025-01-31';
    case 'date-time':
      return '2025-01-31T12:00:00Z';
    case 'uuid':
      return '00000000-0000-4000-8000-000000000000';
    case 'email':
      return 'name@example.com';
    case 'uri':
    case 'url':
      return 'https://example.com';
    default:
      return 'text';
  }
}
