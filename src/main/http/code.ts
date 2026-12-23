import type { Auth } from '../../shared/auth.ts';
import type { IpcInput, IpcOutput } from '../../shared/ipc.ts';
import { typeOf } from '../../shared/requests.ts';
import { Resolver } from '../../shared/resolveRequest.ts';
import { writeCode } from '../../shared/transfer/code.ts';
import { plainRequest } from '../../shared/transfer/plainRequest.ts';
import { UrlError } from '../../shared/url.ts';
import { AppError } from '../services/errors.ts';
import type { Services } from '../services/index.ts';
import { AUTH_FIELD } from '../services/localValues.ts';
import { secretOf } from '../services/transfer.ts';

/** Writes a request as code, with its variables filled in. Secrets stay as names unless asked. */
export async function generateCode(
  { library, localValues, settings, variables }: Services,
  { request, requestId, projectId, target, withSecrets }: IpcInput<'code:generate'>,
): Promise<IpcOutput<'code:generate'>> {
  if (typeOf(request) !== 'http') {
    throw new AppError('invalid_input', 'Only HTTP requests can be shown as code.');
  }
  const place = (requestId && library.placeOf(requestId)) || { projectId, folderId: null };
  const environmentId = place.projectId && settings.get().activeEnvironments[place.projectId];
  const resolver = new Resolver(
    await variables.setFor(place.projectId, environmentId ?? null, withSecrets),
  );
  const filled = resolver.request(request);
  const auth = library.effectiveAuth(request.auth, place);
  const secretId = secretOf(auth)?.secretId ?? null;
  const typed =
    withSecrets && secretId !== null
      ? await localValues.getSecret(secretId, AUTH_FIELD)
      : undefined;
  let isLeftOut = false;

  try {
    const { plain, notes } = plainRequest(filled, fillAuth(auth, resolver), (secret, what) => {
      if (secret.secretId === null) return resolver.text(secret.text);
      if (typed !== undefined) return resolver.text(typed);
      isLeftOut = true;
      return `{{${what}}}`;
    });
    const written = writeCode(target, plain);
    const named = (kinds: readonly string[]) => [
      ...new Set(resolver.problems.filter((p) => kinds.includes(p.kind)).map((p) => p.name)),
    ];
    const missing = named(['undefined', 'loop']);
    if (missing.length > 0) {
      notes.unshift(
        `These variables have no value, so their names are left in: ${missing.join(', ')}.`,
      );
    }
    if (isLeftOut || named(['no-value']).length > 0) {
      notes.unshift(
        withSecrets
          ? 'This computer does not have all the secrets. Their names are left in the code.'
          : 'Secrets are left out. Their names are in the code instead.',
      );
    }
    return { code: written.code, notes: [...new Set([...notes, ...written.notes])] };
  } catch (error) {
    if (error instanceof UrlError) throw new AppError('invalid_input', error.message);
    throw error;
  }
}

function fillAuth(auth: Auth, resolver: Resolver): Auth {
  if (auth.type === 'basic') return { ...auth, username: resolver.text(auth.username) };
  return auth.type === 'apikey' ? { ...auth, key: resolver.text(auth.key) } : auth;
}
