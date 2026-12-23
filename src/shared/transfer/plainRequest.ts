import type { Auth, SecretText } from '../auth.ts';
import type { HeaderList } from '../records.ts';
import type { RequestContent } from '../requests.ts';
import { resolveUrl } from '../url.ts';
import { variablePattern } from '../variables.ts';
import { fileNameOf } from './tree.ts';

export type FormField = { name: string; value: string } | { name: string; fileName: string };

export type PlainBody =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'form'; fields: FormField[] }
  | { kind: 'file'; fileName: string };

/** A request as it goes over the network, for writing it down as code. */
export interface PlainRequest {
  method: string;
  url: string;
  headers: HeaderList;
  basic: { username: string; password: string } | undefined;
  body: PlainBody;
  followRedirects: boolean;
  verifyTls: boolean;
}

/** Keeps "{{name}}" readable where the text around it gets encoded. */
class Placeholders {
  readonly #found: string[] = [];
  readonly hide = (text: string) =>
    text.replace(variablePattern, (all) => `lpvar${this.#found.push(all) - 1}x`);
  readonly show = (text: string) =>
    text.replace(/lpvar(\d+)x/g, (all, index: string) => this.#found[Number(index)] ?? all);
}

const contentTypes = {
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  text: 'text/plain',
  javascript: 'application/javascript',
};

/**
 * `auth` is what applies after "same as parent". `secretOf` gives the text for a password that
 * is not a variable, which can be a placeholder. Throws a `UrlError` if the URL cannot be used.
 */
export function plainRequest(
  request: RequestContent,
  auth: Auth,
  secretOf: (secret: SecretText, what: string) => string,
): { plain: PlainRequest; notes: string[] } {
  const notes: string[] = [];
  const headers: HeaderList = request.headers
    .filter((row) => row.enabled && row.key.trim() !== '')
    .map((row) => [row.key.trim(), row.value]);
  const hasHeader = (name: string) => headers.some(([key]) => key.toLowerCase() === name);
  // What the user typed wins, the same as when sending.
  const add = (name: string, value: string) => {
    if (!hasHeader(name.toLowerCase())) headers.push([name, value]);
  };

  let url = plainUrl(request);
  let basic: PlainRequest['basic'];
  switch (auth.type) {
    case 'basic':
      if (!hasHeader('authorization')) {
        basic = { username: auth.username, password: secretOf(auth.password, 'password') };
      }
      break;
    case 'bearer': {
      const token = secretOf(auth.token, 'token');
      if (token !== '') add('Authorization', `Bearer ${token}`);
      break;
    }
    case 'apikey': {
      const value = secretOf(auth.value, 'api_key');
      if (auth.key.trim() === '') break;
      if (auth.in === 'header') add(auth.key.trim(), value);
      else url = withParam(url, auth.key.trim(), value);
      break;
    }
    case 'oauth2':
      add('Authorization', 'Bearer {{access_token}}');
      notes.push('Put a current OAuth 2.0 token in place of {{access_token}}.');
      break;
    case 'none':
    case 'inherit':
  }

  const body = (): PlainBody => {
    const source = request.body;
    switch (source.type) {
      case 'none':
        return { kind: 'none' };
      case 'raw':
        add('Content-Type', contentTypes[source.language]);
        return { kind: 'text', text: source.text };
      case 'urlencoded': {
        add('Content-Type', 'application/x-www-form-urlencoded');
        const { hide, show } = new Placeholders();
        const rows = source.rows.filter((row) => row.enabled && row.key !== '');
        const pairs = rows.map((row): [string, string] => [hide(row.key), hide(row.value)]);
        return { kind: 'text', text: show(new URLSearchParams(pairs).toString()) };
      }
      case 'graphql': {
        add('Content-Type', 'application/json');
        let variables: unknown;
        try {
          variables = source.variables.trim() === '' ? undefined : JSON.parse(source.variables);
        } catch {
          notes.push('The GraphQL variables are not valid JSON, so they are left out.');
        }
        return { kind: 'text', text: JSON.stringify({ query: source.query, variables }) };
      }
      case 'form-data': {
        const typed = headers.findIndex(([name]) => name.toLowerCase() === 'content-type');
        if (typed >= 0 && !/boundary=/i.test(headers[typed]?.[1] ?? '')) headers.splice(typed, 1);
        const fields = source.rows
          .filter((row) => row.enabled && row.key !== '')
          .map((row): FormField => {
            if (row.kind === 'text') return { name: row.key, value: row.value };
            return { name: row.key, fileName: fileNameOf(row.file?.fileName ?? '') || 'file' };
          });
        if (fields.some((field) => 'fileName' in field)) notes.push(fileNote);
        return { kind: 'form', fields };
      }
      case 'binary':
        add('Content-Type', 'application/octet-stream');
        notes.push(fileNote);
        return { kind: 'file', fileName: fileNameOf(source.file?.fileName ?? '') || 'file' };
    }
  };
  const { followRedirects, verifyTls } = request.settings;
  const method = request.method.trim() || 'GET';
  const plain = { method, url, headers, basic, body: body(), followRedirects, verifyTls };
  return { plain, notes };
}

const fileNote = 'Files are named without their folder. Run the code where the files are.';

function plainUrl({ url, pathVariables }: RequestContent): string {
  const { hide, show } = new Placeholders();
  const hidden = hide(url.trim());
  // The first variable often holds "https://" and the host.
  const startsWithVariable = /^lpvar0x/.test(hidden);
  const values = pathVariables.map((variable) => ({
    ...variable,
    value: hide(variable.value || `{{${variable.key}}}`),
  }));
  const { href } = resolveUrl(startsWithVariable ? `http://${hidden}` : hidden, values);
  return show(startsWithVariable ? href.replace(/^http:\/\//, '') : href);
}

function withParam(url: string, key: string, value: string): string {
  const { hide, show } = new Placeholders();
  const param = show(`${encodeURIComponent(hide(key))}=${encodeURIComponent(hide(value))}`);
  const [, base = url, fragment = ''] = /^([^#]*)(#.*)?$/s.exec(url) ?? [];
  return `${base}${base.includes('?') ? '&' : '?'}${param}${fragment}`;
}
