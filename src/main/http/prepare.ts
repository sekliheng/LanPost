import type { Auth, SecretText } from '../../shared/auth.ts';
import type { HeaderList } from '../../shared/records.ts';
import type { RequestData } from '../../shared/requests.ts';
import { Resolver } from '../../shared/resolveRequest.ts';
import { splitUrl } from '../../shared/url.ts';
import type { VariableProblem } from '../../shared/variables.ts';
import type { Services } from '../services/index.ts';
import { AUTH_FIELD } from '../services/localValues.ts';
import { InputError } from './errors.ts';
import type { OAuthService } from './oauth.ts';

type Prepares = Pick<Services, 'library' | 'localValues' | 'settings' | 'variables'>;

export async function createResolver(
  { settings, variables }: Pick<Services, 'settings' | 'variables'>,
  projectId: string | null,
): Promise<Resolver> {
  const environmentId = projectId && settings.get().activeEnvironments[projectId];
  return new Resolver(await variables.setFor(projectId, environmentId ?? null));
}

export const missingSecret = (what: string) =>
  new InputError(
    'input',
    `This computer does not have the ${what} for this request.`,
    'Passwords and tokens are only kept on the computer where they were typed.',
    [`Enter the ${what} again where this request’s auth is set.`],
  );

/** Reads a password or token, from its variables or from this computer's encrypted storage. */
export async function readSecret(
  { text, secretId }: SecretText,
  what: string,
  resolver: Resolver,
  localValues: Services['localValues'],
): Promise<string> {
  let value = resolver.text(text);
  if (secretId !== null) {
    const saved = await localValues.getSecret(secretId, AUTH_FIELD);
    if (saved === undefined) throw missingSecret(what);
    value = resolver.text(saved);
  }
  resolver.addSecret(value);
  return value;
}

export interface PreparedRequest {
  request: RequestData;
  /** Comes from the auth settings. Never sent on to another server. */
  credentials: HeaderList;
}

/** Fills in variables and turns the auth settings into headers or params. */
export async function prepareRequest(
  services: Prepares,
  oauth: OAuthService,
  resolver: Resolver,
  original: RequestData,
  place: { projectId: string | null; folderId: string | null },
  signal: AbortSignal,
): Promise<PreparedRequest> {
  const { library, localValues } = services;
  const request = resolver.request(original);
  const auth: Auth = library.effectiveAuth(original.auth, place);
  const credentials: HeaderList = [];
  const secret = (text: SecretText, what: string) => readSecret(text, what, resolver, localValues);

  switch (auth.type) {
    case 'none':
    case 'inherit':
      break;
    case 'basic': {
      const username = resolver.text(auth.username);
      const password = await secret(auth.password, 'password');
      const encoded = Buffer.from(`${username}:${password}`).toString('base64');
      if (password !== '') resolver.addSecret(encoded);
      credentials.push(['Authorization', `Basic ${encoded}`]);
      break;
    }
    case 'bearer': {
      const token = (await secret(auth.token, 'token')).trim();
      if (token !== '') credentials.push(['Authorization', `Bearer ${token}`]);
      break;
    }
    case 'apikey': {
      const key = resolver.text(auth.key).trim();
      const value = await secret(auth.value, 'API key');
      if (key === '') break;
      if (auth.in === 'header') credentials.push([key, value.trim()]);
      else request.url = withParam(request.url, key, value);
      break;
    }
    case 'oauth2': {
      // Say what is missing before contacting the token server.
      checkProblems(resolver.problems);
      const token = await oauth.tokenFor(auth, place.projectId, request.settings.verifyTls, signal);
      resolver.addSecret(token);
      credentials.push(['Authorization', `Bearer ${token}`]);
    }
  }
  checkProblems(resolver.problems);
  return { request, credentials };
}

function withParam(url: string, key: string, value: string): string {
  const { base, query, fragment } = splitUrl(url);
  const param = `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  return `${base}?${query ? `${query}&` : ''}${param}${fragment}`;
}

export function checkProblems(problems: readonly VariableProblem[]): void {
  const [first] = problems;
  if (!first) return;
  const names = [...new Set(problems.map((p) => `“${p.name}”`))];
  if (names.length > 1) {
    throw new InputError(
      'input',
      'Some variables could not be filled in.',
      `Check ${names.join(', ')}.`,
      ['Hover over a variable to see its value.', 'Check that the right environment is chosen.'],
    );
  }
  const name = names[0] ?? '';
  switch (first.kind) {
    case 'undefined':
      throw new InputError('input', `The variable ${name} is not defined.`, '', [
        'Check the name, and that the right environment is chosen.',
        'Add it to the environment, the project or the global variables.',
      ]);
    case 'no-value':
      throw new InputError(
        'input',
        `The secret variable ${name} has no value on this computer.`,
        'Secret values are never shared, so each person enters their own.',
        ['Enter its value where the variable is defined.'],
      );
    case 'loop':
      throw new InputError('input', `The variable ${name} refers back to itself.`, '', [
        'Change its value so that it does not lead back to its own name.',
      ]);
  }
}
