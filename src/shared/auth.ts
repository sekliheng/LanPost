import { z } from 'zod';

const onlyReferences = /^(?:\{\{[^{}]+\}\})+$/;

/** True for text such as "{{token}}", which names a variable and holds no secret itself. */
export const isOnlyReferences = (text: string) => onlyReferences.test(text);

/**
 * A password or token. Only references to variables may be kept in the record. Anything
 * else is encrypted in local_values under `secretId`, and never leaves this computer.
 */
export const secretTextSchema = z.object({
  text: z
    .string()
    .refine((text) => text === '' || isOnlyReferences(text), 'A secret cannot be stored here.'),
  secretId: z.uuid().nullable(),
});
export type SecretText = z.infer<typeof secretTextSchema>;

export const emptySecret: SecretText = { text: '', secretId: null };

export const oauth2Schema = z.object({
  type: z.literal('oauth2'),
  grant: z.enum(['client_credentials', 'authorization_code']),
  authUrl: z.string(),
  tokenUrl: z.string(),
  clientId: z.string(),
  clientSecret: secretTextSchema,
  scope: z.string(),
  /** Where the client ID and secret go in the token request. */
  clientAuth: z.enum(['header', 'body']),
  /** An address on this computer. The browser returns there after signing in. */
  redirectUri: z.string(),
});
export type OAuth2 = z.infer<typeof oauth2Schema>;

export const authSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('inherit') }),
  z.object({ type: z.literal('basic'), username: z.string(), password: secretTextSchema }),
  z.object({ type: z.literal('bearer'), token: secretTextSchema }),
  z.object({
    type: z.literal('apikey'),
    key: z.string(),
    value: secretTextSchema,
    in: z.enum(['header', 'query']),
  }),
  oauth2Schema,
]);
export type Auth = z.infer<typeof authSchema>;
export type AuthType = Auth['type'];

export const emptyAuth: { [T in AuthType]: Extract<Auth, { type: T }> } = {
  none: { type: 'none' },
  inherit: { type: 'inherit' },
  basic: { type: 'basic', username: '', password: emptySecret },
  bearer: { type: 'bearer', token: emptySecret },
  apikey: { type: 'apikey', key: 'X-Api-Key', value: emptySecret, in: 'header' },
  oauth2: {
    type: 'oauth2',
    grant: 'client_credentials',
    authUrl: '',
    tokenUrl: '',
    clientId: '',
    clientSecret: emptySecret,
    scope: '',
    clientAuth: 'header',
    redirectUri: 'http://127.0.0.1:53210/callback',
  },
};

export const authLabels: Record<AuthType, string> = {
  inherit: 'Same as parent',
  none: 'No auth',
  basic: 'Basic',
  bearer: 'Bearer token',
  apikey: 'API key',
  oauth2: 'OAuth 2.0',
};

interface Parent {
  id: string;
  name: string;
  auth: Auth;
}
interface FolderParent extends Parent {
  parentId: string | null;
}

/** Follows "inherit" up through folders to the project. `from` is where the auth is set. */
export function effectiveAuth(
  auth: Auth,
  place: { projectId: string | null; folderId: string | null },
  find: {
    folder: (id: string) => FolderParent | undefined;
    project: (id: string) => Parent | undefined;
  },
): { auth: Auth; from: string | undefined } {
  let current = { auth, from: undefined as string | undefined };
  let folderId = place.folderId;
  const seen = new Set<string>();
  while (current.auth.type === 'inherit' && folderId !== null && !seen.has(folderId)) {
    seen.add(folderId);
    const folder = find.folder(folderId);
    if (!folder) break;
    current = { auth: folder.auth, from: folder.name };
    folderId = folder.parentId;
  }
  if (current.auth.type === 'inherit' && place.projectId !== null) {
    const project = find.project(place.projectId);
    if (project) current = { auth: project.auth, from: project.name };
  }
  return current.auth.type === 'inherit' ? { auth: emptyAuth.none, from: undefined } : current;
}

export const oauthStatusSchema = z.object({
  state: z.enum(['none', 'valid', 'expired']),
  expiresAt: z.number().nullable(),
});
export type OAuthStatus = z.infer<typeof oauthStatusSchema>;
