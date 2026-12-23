import type { Auth, SecretText } from '../auth.ts';
import type { Body, FormRow, RequestData, Row } from '../requests.ts';
import { typeLabels } from '../realtime/request.ts';
import { defaultRequestSettings, typeOf } from '../requests.ts';
import { splitUrl } from '../url.ts';
import { textFromBase64 } from './postmanImport.ts';
import type { Report } from './report.ts';
import {
  fileNameOf,
  plainSecret,
  type ProjectTree,
  type Scripts,
  type Secrets,
  type TreeExample,
  type TreeItem,
  type TreeRequest,
  type TreeVariable,
} from './tree.ts';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

/** A Postman Collection v2.1. With an empty `secrets`, passwords and tokens are left out. */
export function writePostman(tree: ProjectTree, secrets: Secrets, report: Report): string {
  const collection = {
    info: {
      _postman_id: crypto.randomUUID(),
      name: tree.name,
      ...described(tree.description),
      schema: SCHEMA,
    },
    item: itemsOf(tree.items, secrets, report, ''),
    ...authField(tree.auth, secrets, report, tree.name),
    ...events(tree.scripts),
    ...(tree.variables.length > 0 && { variable: tree.variables.map(variableOf) }),
  };
  for (const { name } of tree.documents) report.skipped('Documents. Use a backup for these.', name);
  for (const { name } of tree.environments) {
    report.skipped('Environments. Use a backup for these.', name);
  }
  return `${JSON.stringify(collection, null, 2)}\n`;
}

const variableOf = ({ key, value, isSecret, enabled, localValue }: TreeVariable) => ({
  key,
  value: localValue ?? value,
  type: isSecret ? 'secret' : 'string',
  ...(!enabled && { disabled: true }),
});

const described = (description: string) => (description === '' ? {} : { description });

function events({ preRequest, test }: Scripts) {
  const list = [
    ['prerequest', preRequest],
    ['test', test],
  ].filter(([, text]) => text !== '');
  if (list.length === 0) return {};
  return {
    event: list.map(([listen, text = '']) => ({
      listen,
      script: { type: 'text/javascript', exec: text.split('\n') },
    })),
  };
}

function itemsOf(
  items: readonly TreeItem[],
  secrets: Secrets,
  report: Report,
  path: string,
): object[] {
  return items.flatMap((item) => {
    const here = path === '' ? item.name : `${path} / ${item.name}`;
    if (item.type === 'request') {
      const type = typeOf(item.content);
      if (type !== 'http') {
        const label = typeLabels[type];
        report.skipped(`${label} requests. This format has no place for them. Use a backup.`, here);
        return [];
      }
    }
    if (item.type === 'request') return requestOf(item, secrets, report, here);
    return {
      name: item.name,
      ...described(item.description),
      item: itemsOf(item.items, secrets, report, here),
      ...authField(item.auth, secrets, report, here),
      ...events(item.scripts),
    };
  });
}

function requestOf(request: TreeRequest, secrets: Secrets, report: Report, here: string) {
  const { settings } = request.content;
  const behavior = {
    ...(!settings.followRedirects && { followRedirects: false }),
    ...(!settings.verifyTls && { strictSSL: false }),
  };
  if (settings.timeoutMs !== defaultRequestSettings.timeoutMs) {
    report.skipped('The timeout of a request.', here);
  }
  return {
    name: request.name,
    ...events(request.scripts),
    ...(Object.keys(behavior).length > 0 && { protocolProfileBehavior: behavior }),
    request: {
      ...contentOf(request.content),
      ...authField(request.content.auth, secrets, report, here),
    },
    response: request.examples.map((example) => exampleOf(example, report, here)),
  };
}

const contentOf = ({
  method,
  headers,
  url,
  params,
  pathVariables,
  body,
  description,
}: RequestData) => ({
  method,
  header: headers.map(rowOf),
  url: urlOf(url, params, pathVariables),
  ...(body.type !== 'none' && { body: bodyOf(body) }),
  ...described(description),
});

const rowOf = ({ key, value, enabled, description }: Row) => ({
  key,
  value,
  ...described(description),
  ...(!enabled && { disabled: true }),
});

function urlOf(raw: string, params: readonly Row[], pathVariables: RequestData['pathVariables']) {
  const { base, query, fragment } = splitUrl(raw);
  const [, protocol, address = ''] = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(.*)$/is.exec(base) ?? [];
  const slash = address.indexOf('/');
  const server = slash < 0 ? address : address.slice(0, slash);
  const [, host = server, port] = /^(.*):(\d+)$/.exec(server) ?? [];
  // "?debug" has no "=", which is written as null.
  const bare = new Set(query?.split('&').filter((s) => s !== '' && !s.includes('=')));
  return {
    raw,
    ...(protocol && { protocol }),
    host: host.startsWith('{{') ? [host] : host.split('.'),
    ...(port && { port }),
    ...(slash >= 0 && { path: address.slice(slash + 1).split('/') }),
    ...(params.length > 0 && {
      query: params.map((row) => ({
        ...rowOf(row),
        value: row.value === '' && bare.has(row.key) ? null : row.value,
      })),
    }),
    ...(fragment !== '' && { hash: fragment.slice(1) }),
    ...(pathVariables.length > 0 && {
      variable: pathVariables.map(({ key, value, description }) => ({
        key,
        value,
        ...described(description),
      })),
    }),
  };
}

function bodyOf(body: Exclude<Body, { type: 'none' }>) {
  switch (body.type) {
    case 'raw':
      return { mode: 'raw', raw: body.text, options: { raw: { language: body.language } } };
    case 'urlencoded':
      return { mode: 'urlencoded', urlencoded: body.rows.map(rowOf) };
    case 'form-data':
      return { mode: 'formdata', formdata: body.rows.map(formRowOf) };
    case 'graphql':
      return { mode: 'graphql', graphql: { query: body.query, variables: body.variables } };
    case 'binary':
      return { mode: 'file', file: body.file ? { src: fileNameOf(body.file.fileName) } : {} };
  }
}

function formRowOf(row: FormRow) {
  const { value, ...rest } = rowOf(row);
  if (row.kind === 'text') return { ...rest, value, type: 'text' };
  // Never the path, which only means something on this computer.
  return { ...rest, type: 'file', src: row.file ? fileNameOf(row.file.fileName) : [] };
}

function exampleOf(
  { name, request, status, statusText, headers, body }: TreeExample,
  report: Report,
  here: string,
) {
  const text = textFromBase64(body);
  if (text === undefined) {
    report.skipped('Bodies of examples that are not text.', `${here} / ${name}`);
  }
  return {
    name,
    originalRequest: contentOf(request),
    status: statusText,
    code: status,
    header: headers.map(([key, value]) => ({ key, value })),
    cookie: [],
    body: text ?? '',
  };
}

function authField(auth: Auth, secrets: Secrets, report: Report, here: string) {
  if (auth.type === 'inherit') return {};
  if (auth.type === 'none') return { auth: { type: 'noauth' } };
  const secret = (text: SecretText) => {
    const value = plainSecret(text, secrets);
    if (value === undefined) report.skipped('Passwords and tokens.', here);
    return value ?? '';
  };
  const values = (): Record<string, string> => {
    switch (auth.type) {
      case 'basic':
        return { username: auth.username, password: secret(auth.password) };
      case 'bearer':
        return { token: secret(auth.token) };
      case 'apikey':
        return { key: auth.key, value: secret(auth.value), in: auth.in };
      case 'oauth2':
        return {
          grant_type:
            auth.grant === 'authorization_code' ? 'authorization_code_with_pkce' : auth.grant,
          authUrl: auth.authUrl,
          accessTokenUrl: auth.tokenUrl,
          clientId: auth.clientId,
          clientSecret: secret(auth.clientSecret),
          scope: auth.scope,
          client_authentication: auth.clientAuth,
          redirect_uri: auth.redirectUri,
          addTokenTo: 'header',
        };
    }
  };
  const list = Object.entries(values()).map(([key, value]) => ({ key, value, type: 'string' }));
  return { auth: { type: auth.type, [auth.type]: list } };
}
