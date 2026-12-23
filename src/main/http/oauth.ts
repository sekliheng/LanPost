import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { APP_NAME } from '../../shared/app.ts';
import { cssColors } from '../../shared/colors.ts';
import type { OAuth2, OAuthStatus } from '../../shared/auth.ts';
import { emptyRequest, newRow } from '../../shared/requests.ts';
import { AppError } from '../services/errors.ts';
import type { Services } from '../services/index.ts';
import type { BodyStore } from './bodyStore.ts';
import { sendRequest, type Network } from './engine.ts';
import { CancelledError, InputError } from './errors.ts';
import { Masker } from './mask.ts';
import { checkProblems, createResolver, readSecret } from './prepare.ts';

const TOKEN_FIELD = 'oauth';
const TOKEN_TIMEOUT_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
/** A token this close to its end is renewed first. */
const EXPIRY_MARGIN_MS = 30_000;

const tokenSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string().nullable(),
  expiresAt: z.number().nullable(),
});
type Token = z.infer<typeof tokenSchema>;

const answerSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.coerce.number().positive().optional().catch(undefined),
});

/** The settings with variables filled in. */
interface Client {
  /** Who shares the project with us, or null if it is ours. */
  owner: string | null;
  grant: OAuth2['grant'];
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  clientAuth: OAuth2['clientAuth'];
  redirectUri: string;
  verifyTls: boolean;
  masker: Masker;
}

interface Dependencies {
  services: Services;
  network: Network;
  bodies: BodyStore;
  openBrowser: (url: string) => Promise<void>;
}

/** Gets OAuth 2.0 tokens and keeps them, encrypted, on this computer. */
export class OAuthService {
  readonly #services: Services;
  readonly #network: Network;
  readonly #bodies: BodyStore;
  readonly #openBrowser: (url: string) => Promise<void>;
  readonly #flows = new Map<string, AbortController>();
  /** Requests sent at the same time share one renewal, since a refresh token may work once. */
  readonly #renewals = new Map<string, Promise<Token>>();

  constructor({ services, network, bodies, openBrowser }: Dependencies) {
    this.#services = services;
    this.#network = network;
    this.#bodies = bodies;
    this.#openBrowser = openBrowser;
  }

  /** A token that can be used now. Renews it if that needs no sign-in. */
  async tokenFor(
    auth: OAuth2,
    projectId: string | null,
    verifyTls: boolean,
    signal: AbortSignal,
  ): Promise<string> {
    const client = await this.#client(auth, projectId, verifyTls);
    const id = tokenId(client);
    const token = await this.#read(id);
    if (token && stateOf(token) === 'valid') return token.accessToken;
    const refreshToken = token?.refreshToken;
    if (client.grant === 'authorization_code' && !refreshToken) {
      throw new InputError(
        'input',
        token ? 'The access token has expired.' : 'This request needs an access token.',
        'Its auth is OAuth 2.0 with a sign-in in the browser.',
        ['Open the auth settings and choose “Get token”.'],
      );
    }
    let renewal = this.#renewals.get(id);
    if (!renewal) {
      renewal = this.#renew(client, id, refreshToken ?? null).finally(() =>
        this.#renewals.delete(id),
      );
      this.#renewals.set(id, renewal);
    }
    const cancelled = new Promise<never>((_resolve, reject) => {
      const cancel = () => reject(new CancelledError('Cancelled'));
      if (signal.aborted) cancel();
      signal.addEventListener('abort', cancel, { once: true });
    });
    return (await Promise.race([renewal, cancelled])).accessToken;
  }

  /** Gets a new token now, with a sign-in in the browser if the grant needs one. */
  async getToken(
    flowId: string,
    auth: OAuth2,
    projectId: string | null,
    verifyTls: boolean,
  ): Promise<OAuthStatus> {
    const controller = new AbortController();
    this.#flows.set(flowId, controller);
    try {
      const client = await this.#client(auth, projectId, verifyTls);
      const token =
        client.grant === 'client_credentials'
          ? await this.#request(client, clientCredentials(client), controller.signal)
          : await this.#signIn(client, controller.signal);
      await this.#save(tokenId(client), token);
      return statusOf(token);
    } catch (error) {
      if (error instanceof CancelledError) throw new AppError('not_allowed', 'Cancelled.');
      if (error instanceof InputError) {
        const { title, detail } = error.failure;
        throw new AppError('not_allowed', [title, detail].filter(Boolean).join(' '));
      }
      throw error;
    } finally {
      this.#flows.delete(flowId);
    }
  }

  cancel(flowId: string): void {
    this.#flows.get(flowId)?.abort();
  }

  async status(auth: OAuth2, projectId: string | null): Promise<OAuthStatus> {
    const token = await this.#read(await this.#idOf(auth, projectId));
    return token ? statusOf(token) : { state: 'none', expiresAt: null };
  }

  async forget(auth: OAuth2, projectId: string | null): Promise<void> {
    await this.#services.localValues.remove(await this.#idOf(auth, projectId), TOKEN_FIELD);
  }

  /** Unlike `#client`, works while the settings are not complete. */
  async #idOf(auth: OAuth2, projectId: string | null): Promise<string> {
    const resolver = await createResolver(this.#services, projectId);
    const fields = resolvedFields(auth, (text) => resolver.text(text).trim());
    return tokenId({ ...fields, owner: this.#services.library.hostOf(projectId) });
  }

  async #client(auth: OAuth2, projectId: string | null, verifyTls: boolean): Promise<Client> {
    const { localValues } = this.#services;
    const resolver = await createResolver(this.#services, projectId);
    const fields = resolvedFields(auth, (text) => resolver.text(text).trim());
    const clientSecret = await readSecret(
      auth.clientSecret,
      'client secret',
      resolver,
      localValues,
    );
    checkProblems(resolver.problems);
    requireUrl(fields.tokenUrl, 'token URL');
    if (fields.clientId === '') throw incomplete('Enter the client ID.');
    const owner = this.#services.library.hostOf(projectId);
    return { ...fields, owner, clientSecret, verifyTls, masker: new Masker(resolver.secrets) };
  }

  async #renew(client: Client, id: string, refreshToken: string | null): Promise<Token> {
    const { signal } = new AbortController();
    if (refreshToken !== null) {
      try {
        const token = await this.#request(
          client,
          { grant_type: 'refresh_token', refresh_token: refreshToken },
          signal,
        );
        // Servers that do not send a new refresh token expect the old one to be kept.
        const kept = { ...token, refreshToken: token.refreshToken ?? refreshToken };
        await this.#save(id, kept);
        return kept;
      } catch (error) {
        if (client.grant === 'authorization_code') throw error;
      }
    }
    const token = await this.#request(client, clientCredentials(client), signal);
    await this.#save(id, token);
    return token;
  }

  async #signIn(client: Client, signal: AbortSignal): Promise<Token> {
    const authUrl = requireUrl(client.authUrl, 'authorization URL');
    const redirect = readRedirectUri(client.redirectUri);
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(24).toString('base64url');

    const server = http.createServer();
    try {
      await listenOn(server, redirect);
      const code = waitForCode(server, redirect, state, signal);
      // A failure while the browser opens must not count as unhandled.
      code.catch(() => undefined);
      const params: Record<string, string> = {
        response_type: 'code',
        client_id: client.clientId,
        redirect_uri: client.redirectUri,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        ...(client.scope !== '' && { scope: client.scope }),
      };
      for (const [name, value] of Object.entries(params)) authUrl.searchParams.set(name, value);
      await this.#openBrowser(authUrl.href);
      return await this.#request(
        client,
        {
          grant_type: 'authorization_code',
          code: await code,
          redirect_uri: client.redirectUri,
          code_verifier: verifier,
        },
        signal,
      );
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  /** Sends a token request with the same proxy and certificates as other requests. */
  async #request(
    client: Client,
    fields: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Token> {
    const { clientId, clientSecret, masker } = client;
    const body = { ...fields };
    const credentials: [string, string][] = [];
    if (client.clientAuth === 'header' && clientSecret !== '') {
      const pair = [clientId, clientSecret].map(formEncode).join(':');
      credentials.push(['Authorization', `Basic ${Buffer.from(pair).toString('base64')}`]);
    } else {
      body['client_id'] = clientId;
      if (clientSecret !== '') body['client_secret'] = clientSecret;
    }
    const rows = Object.entries(body).map(([key, value]) => newRow(key, value));
    const { outcome } = await sendRequest({
      request: {
        ...emptyRequest(),
        method: 'POST',
        url: client.tokenUrl,
        headers: [newRow('Accept', 'application/json')],
        body: { type: 'urlencoded', rows },
        settings: {
          timeoutMs: TOKEN_TIMEOUT_MS,
          followRedirects: false,
          verifyTls: client.verifyTls,
        },
      },
      credentials,
      network: this.#network,
      findFile: () => undefined,
      newWriter: () => this.#bodies.newWriter(),
      signal,
    });
    if (!outcome.ok) {
      if (outcome.failure.kind === 'cancelled') throw new CancelledError('Cancelled');
      const { kind, title, detail, hints } = masker.failure(outcome.failure);
      throw new InputError(kind, `No token was received. ${title}`, detail, hints);
    }
    this.#bodies.discard(outcome.body);
    const text = outcome.body.shown.toString();
    const answer = readAnswer(text);
    const token = answerSchema.safeParse(answer);
    if (outcome.status >= 200 && outcome.status < 300 && token.success) {
      const { access_token, refresh_token, expires_in } = token.data;
      return {
        accessToken: access_token,
        refreshToken: refresh_token ?? null,
        expiresAt: expires_in === undefined ? null : Date.now() + expires_in * 1000,
      };
    }
    // Only the standard error fields are shown, because the rest could hold a token.
    const reasons = [answer['error'], answer['error_description']].filter(
      (part) => typeof part === 'string',
    );
    throw new InputError(
      'network',
      `The token server did not give a token (status ${outcome.status}).`,
      masker.text(reasons.join(': ')).slice(0, 1000),
      ['Check the token URL, client ID, client secret and scope in the auth settings.'],
    );
  }

  async #read(id: string): Promise<Token | undefined> {
    const text = await this.#services.localValues.getSecret(id, TOKEN_FIELD);
    return text === undefined ? undefined : tokenSchema.parse(JSON.parse(text));
  }

  #save(id: string, token: Token): Promise<void> {
    return this.#services.localValues.setSecret(id, TOKEN_FIELD, JSON.stringify(token));
  }
}

const resolvedFields = (auth: OAuth2, fill: (text: string) => string) => ({
  grant: auth.grant,
  authUrl: auth.grant === 'authorization_code' ? fill(auth.authUrl) : '',
  tokenUrl: fill(auth.tokenUrl),
  clientId: fill(auth.clientId),
  scope: fill(auth.scope),
  clientAuth: auth.clientAuth,
  redirectUri: auth.grant === 'authorization_code' ? fill(auth.redirectUri) : '',
});

/**
 * The same settings share a token. Another environment usually means another token. Projects
 * from other people have their own, so that they cannot use a token from one of ours.
 */
function tokenId({
  grant,
  authUrl,
  tokenUrl,
  clientId,
  scope,
  owner,
}: Pick<Client, 'grant' | 'authUrl' | 'tokenUrl' | 'clientId' | 'scope' | 'owner'>): string {
  const settings = [grant, authUrl, tokenUrl, clientId, scope];
  const parts = JSON.stringify(owner === null ? settings : [...settings, owner]);
  return `oauth.${createHash('sha256').update(parts).digest('hex')}`;
}

const stateOf = ({ expiresAt }: Token) =>
  expiresAt === null || expiresAt - EXPIRY_MARGIN_MS > Date.now() ? 'valid' : 'expired';

const statusOf = (token: Token): OAuthStatus => ({
  state: stateOf(token),
  expiresAt: token.expiresAt,
});

const clientCredentials = ({ scope }: Client): Record<string, string> => ({
  grant_type: 'client_credentials',
  ...(scope !== '' && { scope }),
});

/** The standard asks for form encoding inside the Basic header. */
const formEncode = (text: string) => new URLSearchParams([['', text]]).toString().slice(1);

function readAnswer(text: string): Record<string, unknown> {
  try {
    return z.record(z.string(), z.unknown()).catch({}).parse(JSON.parse(text));
  } catch {
    // Some servers answer with a form instead of JSON.
    return Object.fromEntries(new URLSearchParams(text));
  }
}

const incomplete = (title: string) =>
  new InputError('input', title, 'The OAuth 2.0 settings are not complete.', [
    'Fill it in where this request’s auth is set.',
  ]);

function requireUrl(text: string, what: string): URL {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (url && (url.protocol === 'https:' || url.protocol === 'http:')) return url;
  throw incomplete(`Enter a ${what} that starts with https:// or http://.`);
}

function readRedirectUri(text: string): URL {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  const isLocal = url && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (isLocal && url.protocol === 'http:' && url.port !== '') return url;
  throw incomplete('Enter a redirect URL such as http://127.0.0.1:53210/callback.');
}

/** Listens on this computer only, so nobody else on the network can reach it. */
function listenOn(server: http.Server, redirect: URL): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      reject(
        error.code === 'EADDRINUSE'
          ? new InputError('input', `Port ${redirect.port} is in use by another program.`, '', [
              'Use another port in the redirect URL. Register the same URL with the server.',
            ])
          : error,
      );
    });
    const host = redirect.hostname.replace(/^\[|\]$/g, '');
    server.listen(Number(redirect.port), host, () => resolve(server.address() as AddressInfo));
  });
}

const page = (message: string) =>
  `<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title><style>${cssColors(['canvas', 'ink'])}body{font:16px system-ui;margin:4rem;text-align:center;color:var(--ink);background:var(--canvas)}</style><p>${message}</p>`;

function waitForCode(
  server: http.Server,
  redirect: URL,
  state: string,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new CancelledError('Cancelled'));
    if (signal.aborted) cancel();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(
      () =>
        reject(new InputError('timeout', 'The sign-in was not finished within 5 minutes.', '', [])),
      SIGN_IN_TIMEOUT_MS,
    );
    server.once('close', () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    });
    server.on('request', (request, response) => {
      const url = new URL(request.url ?? '/', redirect.origin);
      const answer = (status: number, message: string) => {
        response.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'Referrer-Policy': 'no-referrer',
          Connection: 'close',
        });
        response.end(page(message));
      };
      // Other pages can also reach this address, so only an answer with our state counts.
      if (url.pathname !== redirect.pathname || url.searchParams.get('state') !== state) {
        answer(404, 'Nothing here.');
        return;
      }
      const code = url.searchParams.get('code');
      if (code) {
        response.once('finish', () => resolve(code));
        answer(200, `Signed in. You can close this page and return to ${APP_NAME}.`);
        return;
      }
      const reason = ['error', 'error_description']
        .map((name) => url.searchParams.get(name))
        .filter(Boolean)
        .join(': ')
        .slice(0, 500);
      response.once('finish', () =>
        reject(new InputError('input', 'The server refused the sign-in.', reason, [])),
      );
      answer(200, `The sign-in did not work. Return to ${APP_NAME} to see why.`);
    });
  });
}
