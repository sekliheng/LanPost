import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';
import {
  authLabels,
  effectiveAuth,
  emptyAuth,
  emptySecret,
  type Auth,
  type AuthType,
  type OAuth2,
  type OAuthStatus,
  type SecretText,
} from '../../../shared/auth.ts';
import { attempt } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { useReady } from '../stores/data.ts';
import { useTabs } from '../stores/tabs.ts';
import { Autocomplete } from './Autocomplete.tsx';
import { SecretField } from './SecretField.tsx';
import { Button, inputStyle, Note } from './ui.tsx';

const ReadOnlyContext = createContext(false);

const types: AuthType[] = ['inherit', 'none', 'basic', 'bearer', 'apikey', 'oauth2'];

const secretOf = (auth: Auth | undefined, type: AuthType): SecretText | undefined => {
  if (auth?.type !== type) return undefined;
  if (auth.type === 'basic') return auth.password;
  if (auth.type === 'bearer') return auth.token;
  if (auth.type === 'apikey') return auth.value;
  if (auth.type === 'oauth2') return auth.clientSecret;
  return undefined;
};

export function AuthEditor({
  auth,
  saved,
  onChange,
  place,
  canInherit = true,
  choices = types,
  verifyTls = true,
  isReadOnly = false,
}: {
  auth: Auth;
  /** What the saved record holds. */
  saved: Auth | undefined;
  onChange: (auth: Auth) => void;
  /** Where the item is, to look up the auth of its parents. */
  place: { projectId: string | null; folderId: string | null };
  canInherit?: boolean;
  choices?: readonly AuthType[];
  verifyTls?: boolean;
  /** Someone else’s settings. Passwords can still be filled in for this computer. */
  isReadOnly?: boolean;
}) {
  const typeId = useId();
  // Settings of other types are remembered, so trying another type does not lose them.
  const [others, setOthers] = useState<Partial<Record<AuthType, Auth>>>({});
  const choose = (type: AuthType) => {
    setOthers({ ...others, [auth.type]: auth });
    onChange(others[type] ?? emptyAuth[type]);
  };
  const secret = (label: string, value: SecretText, apply: (value: SecretText) => Auth) => (
    <Field label={label}>
      <SecretField
        key={auth.type}
        label={label}
        value={value}
        saved={secretOf(saved, auth.type)}
        isReadOnly={isReadOnly}
        onChange={(next) => onChange(apply(next))}
      />
    </Field>
  );

  return (
    <ReadOnlyContext value={isReadOnly}>
      <div className="flex max-w-xl flex-col gap-3">
        <div className="flex items-center gap-3">
          <label htmlFor={typeId} className="w-28 shrink-0 text-muted">
            Type
          </label>
          <select
            id={typeId}
            disabled={isReadOnly}
            value={auth.type}
            onChange={(event) => {
              const type = types.find((t) => t === event.target.value);
              if (type) choose(type);
            }}
            className={`${inputStyle} w-52`}
          >
            {choices
              .filter((type) => canInherit || type !== 'inherit')
              .map((type) => (
                <option key={type} value={type}>
                  {authLabels[type]}
                </option>
              ))}
          </select>
        </div>
        {auth.type === 'inherit' && <InheritedAuth place={place} />}
        {auth.type === 'none' && <p className="text-muted">No auth is sent.</p>}
        {auth.type === 'basic' && (
          <>
            <TextField
              label="User name"
              value={auth.username}
              onChange={(username) => onChange({ ...auth, username })}
            />
            {secret('Password', auth.password, (password) => ({ ...auth, password }))}
          </>
        )}
        {auth.type === 'bearer' && secret('Token', auth.token, (token) => ({ ...auth, token }))}
        {auth.type === 'apikey' && (
          <>
            <TextField
              label="Name"
              value={auth.key}
              onChange={(key) => onChange({ ...auth, key })}
            />
            {secret('Value', auth.value, (value) => ({ ...auth, value }))}
            <ChoiceField
              label="Send as"
              value={auth.in}
              options={{ header: 'Header', query: 'Query param' }}
              onChange={(next) => onChange({ ...auth, in: next })}
            />
          </>
        )}
        {auth.type === 'oauth2' && (
          <>
            <OAuthFields auth={auth} onChange={onChange}>
              {secret('Client secret', auth.clientSecret, (clientSecret) => ({
                ...auth,
                clientSecret,
              }))}
            </OAuthFields>
            <OAuthToken auth={auth} projectId={place.projectId} verifyTls={verifyTls} />
          </>
        )}
        {secretOf(auth, auth.type) && (
          <p className="text-xs text-muted">
            What you type in a masked field is encrypted and stays on this computer. To use a
            variable instead, enter its name, such as {'{{token}}'}.
          </p>
        )}
      </div>
    </ReadOnlyContext>
  );
}

function InheritedAuth({ place }: { place: Parameters<typeof effectiveAuth>[1] }) {
  const folders = useReady((s) => s.folders);
  const projects = useReady((s) => s.projects);
  const { auth, from } = effectiveAuth(emptyAuth.inherit, place, {
    folder: (id) => folders.get(id),
    project: (id) => projects.get(id),
  });
  return (
    <p className="text-muted">
      {from === undefined
        ? 'This has no parent with auth, so none is sent.'
        : auth.type === 'none'
          ? `“${from}” has no auth, so none is sent.`
          : `Uses ${authLabels[auth.type]} from “${from}”.`}
    </p>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-28 shrink-0 text-muted">{label}</span>
      {children}
    </div>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder = '',
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const isReadOnly = useContext(ReadOnlyContext);
  return (
    <Field label={label}>
      <Autocomplete
        aria-label={label}
        readOnly={isReadOnly}
        placeholder={placeholder}
        value={value}
        onValueChange={onChange}
        boxClassName="flex-1"
        className={inputStyle}
      />
    </Field>
  );
}

function ChoiceField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  const names = Object.keys(options) as T[];
  const isReadOnly = useContext(ReadOnlyContext);
  return (
    <Field label={label}>
      <select
        aria-label={label}
        disabled={isReadOnly}
        value={value}
        onChange={(event) => {
          const next = names.find((name) => name === event.target.value);
          if (next) onChange(next);
        }}
        className={`${inputStyle} flex-1`}
      >
        {names.map((name) => (
          <option key={name} value={name}>
            {options[name]}
          </option>
        ))}
      </select>
    </Field>
  );
}

function OAuthFields({
  auth,
  onChange,
  children,
}: {
  auth: OAuth2;
  onChange: (auth: OAuth2) => void;
  children: ReactNode;
}) {
  const change = (changes: Partial<OAuth2>) => onChange({ ...auth, ...changes });
  const isSignIn = auth.grant === 'authorization_code';
  return (
    <>
      <ChoiceField
        label="Grant"
        value={auth.grant}
        options={{
          client_credentials: 'Client credentials',
          authorization_code: 'Authorization code with PKCE',
        }}
        onChange={(grant) => change({ grant })}
      />
      {isSignIn && (
        <>
          <TextField
            label="Authorization URL"
            placeholder="https://example.com/authorize"
            value={auth.authUrl}
            onChange={(authUrl) => change({ authUrl })}
          />
          <TextField
            label="Redirect URL"
            value={auth.redirectUri}
            onChange={(redirectUri) => change({ redirectUri })}
          />
        </>
      )}
      <TextField
        label="Token URL"
        placeholder="https://example.com/token"
        value={auth.tokenUrl}
        onChange={(tokenUrl) => change({ tokenUrl })}
      />
      <TextField
        label="Client ID"
        value={auth.clientId}
        onChange={(clientId) => change({ clientId })}
      />
      {children}
      <TextField
        label="Scope"
        placeholder="Optional, separated by spaces"
        value={auth.scope}
        onChange={(scope) => change({ scope })}
      />
      <ChoiceField
        label="Client sent in"
        value={auth.clientAuth}
        options={{ header: 'Basic auth header', body: 'Request body' }}
        onChange={(clientAuth) => change({ clientAuth })}
      />
      {isSignIn && (
        <p className="text-xs text-muted">
          Register the redirect URL with the server. Your browser opens for the sign-in and then
          returns to that address on this computer.
        </p>
      )}
    </>
  );
}

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function OAuthToken({
  auth,
  projectId,
  verifyTls,
}: {
  auth: OAuth2;
  projectId: string | null;
  verifyTls: boolean;
}) {
  const [status, setStatus] = useState<OAuthStatus>();
  const [error, setError] = useState<string>();
  const [flowId, setFlowId] = useState<string>();
  const environments = useReady((s) => s.settings.activeEnvironments);
  // Sending can also get or renew a token.
  const responses = useTabs((s) => s.responses);
  // The secret is not part of what a token belongs to, and may still be on its way to main.
  const settings = JSON.stringify({ ...auth, clientSecret: emptySecret });

  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(() => {
      const input = { auth: JSON.parse(settings) as OAuth2, projectId };
      unwrap(api.getOAuthStatus(input)).then(
        (next) => isCurrent && setStatus(next),
        () => isCurrent && setStatus(undefined),
      );
    }, 200);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [settings, projectId, environments, responses]);

  const getToken = async () => {
    const id = crypto.randomUUID();
    setFlowId(id);
    setError(undefined);
    try {
      setStatus(await unwrap(api.getOAuthToken({ flowId: id, auth, projectId, verifyTls })));
    } catch (cause) {
      setError(messageOf(cause));
    }
    setFlowId(undefined);
  };
  const forget = () =>
    attempt(async () => {
      await unwrap(api.forgetOAuthToken({ auth, projectId }));
      setStatus({ state: 'none', expiresAt: null });
    });
  const until = status?.expiresAt ? ` until ${timeFormat.format(status.expiresAt)}` : '';
  const isSignIn = auth.grant === 'authorization_code';

  return (
    <div className="rounded border border-line p-3">
      <div className="flex items-center gap-2">
        <p role="status" className="min-w-0 flex-1">
          {flowId
            ? isSignIn
              ? 'Finish signing in in your browser.'
              : 'Getting a token…'
            : status?.state === 'valid'
              ? `Token saved, valid${until}.`
              : status?.state === 'expired'
                ? 'The saved token has expired. It is renewed when you send, if the server allows it.'
                : isSignIn
                  ? 'No token yet.'
                  : 'No token yet. One is fetched when you send.'}
        </p>
        {flowId ? (
          <Button onClick={() => attempt(() => unwrap(api.cancelOAuth({ flowId })))}>Cancel</Button>
        ) : (
          <>
            {status && status.state !== 'none' && (
              <Button variant="quiet" onClick={forget}>
                Forget token
              </Button>
            )}
            <Button onClick={() => void getToken()}>
              {status?.state === 'valid' ? 'Get new token' : 'Get token'}
            </Button>
          </>
        )}
      </div>
      {error && (
        <Note role="alert" className="mt-2 select-text">
          {error}
        </Note>
      )}
    </div>
  );
}
