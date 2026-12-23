import type { RequestContent, Row } from './requests.ts';
import { splitUrl } from './url.ts';
import type { VariableProblem, VariableSet } from './variables.ts';

/** Keeps a value from being read as more than one query param. */
export const encodeInQuery = (value: string) =>
  value.replace(/[&#+]/g, (character) => encodeURIComponent(character));

/** Fills in variables, and collects what went wrong and which secrets were used. */
export class Resolver {
  readonly problems: VariableProblem[] = [];
  readonly secrets = new Set<string>();
  readonly #variables: VariableSet;

  constructor(variables: VariableSet) {
    this.#variables = variables;
  }

  addSecret(value: string): void {
    if (value !== '') this.secrets.add(value);
  }

  text(text: string, encode?: (value: string) => string): string {
    const resolved = this.#variables.resolve(text, encode);
    this.problems.push(...resolved.problems);
    for (const secret of resolved.secrets) this.secrets.add(secret);
    return resolved.text;
  }

  /** Bodies may contain "{{…}}" that is meant for the server, so unknown names stay. */
  body(text: string): string {
    const resolved = this.#variables.resolve(text);
    this.problems.push(...resolved.problems.filter((p) => p.kind !== 'undefined'));
    for (const secret of resolved.secrets) this.secrets.add(secret);
    return resolved.text;
  }

  url(url: string): string {
    const { base, query, fragment } = splitUrl(url);
    const segments = query?.split('&').map((segment) => {
      const equals = segment.indexOf('=');
      if (equals < 0) return this.text(segment);
      const key = this.text(segment.slice(0, equals), encodeInQuery);
      return `${key}=${this.text(segment.slice(equals + 1), encodeInQuery)}`;
    });
    return this.text(base) + (segments ? `?${segments.join('&')}` : '') + fragment;
  }

  request(request: RequestContent): RequestContent {
    const rows = <T extends Row>(list: readonly T[], fill: (text: string) => string): T[] =>
      list
        .filter((row) => row.enabled)
        .map((row) => ({ ...row, key: fill(row.key), value: fill(row.value) }));
    const strict = (text: string) => this.text(text);
    const lenient = (text: string) => this.body(text);
    const { body } = request;
    const filled = (): RequestContent['body'] => {
      switch (body.type) {
        case 'raw':
          return { ...body, text: lenient(body.text) };
        case 'graphql':
          return { ...body, query: lenient(body.query), variables: lenient(body.variables) };
        case 'urlencoded':
          return { ...body, rows: rows(body.rows, lenient) };
        case 'form-data':
          return { ...body, rows: rows(body.rows, lenient) };
        default:
          return body;
      }
    };
    return {
      ...request,
      method: strict(request.method),
      url: this.url(request.url),
      pathVariables: request.pathVariables.map((v) => ({ ...v, value: strict(v.value) })),
      headers: rows(request.headers, strict),
      body: filled(),
    };
  }
}
