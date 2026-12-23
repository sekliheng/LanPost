import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import type { HeaderList } from '../../shared/records.ts';

const MAX_ANSWER = 64_000;

export interface Answer {
  status: number;
  statusText: string;
  headers: HeaderList;
  body: string;
}

interface AgentInput {
  target: URL;
  open: () => Promise<Duplex>;
  /** Saved cookies. Undefined if the user typed a Cookie header, which wins. */
  cookies: HeaderList[number][] | undefined;
  onCookies: (setCookie: string[]) => void;
}

/**
 * Gives a library that makes its own HTTP requests our connections, so that proxies, TLS and
 * client certificates work as everywhere else. Also keeps what the library does not tell: the
 * real reason of a failure, the server's answer, and its cookies.
 */
export interface HandshakeAgent {
  agent: http.Agent;
  /** Why a connection could not be opened. */
  problem(): unknown;
  first(): Answer | undefined;
  /** The last answer that was not a success. */
  refusal(): Answer | undefined;
  /** Resolves once no request is under way. */
  whenIdle(): Promise<void>;
}

type AddRequest = (request: http.ClientRequest, ...rest: unknown[]) => void;

export function createHandshakeAgent(input: AgentInput): HandshakeAgent {
  let problem: unknown;
  let first: Answer | undefined;
  let refusal: Answer | undefined;
  const jar = new Map(input.cookies);
  const active = new Set<http.ClientRequest>();
  let waiting: (() => void)[] = [];

  const read = (response: http.IncomingMessage) => {
    const { statusCode: status = 0, statusMessage: statusText = '', rawHeaders } = response;
    const setCookie = response.headers['set-cookie'] ?? [];
    if (setCookie.length > 0) input.onCookies(setCookie);
    for (const line of setCookie) {
      const [, name, value] = /^([^=;]*)=([^;]*)/.exec(line) ?? [];
      if (name !== undefined && value !== undefined) jar.set(name.trim(), value.trim());
    }
    const isRefusal = status !== 101 && (status < 200 || status >= 300);
    if (first && !isRefusal) return;
    const headers = rawHeaders.flatMap((name, i): HeaderList =>
      i % 2 === 0 ? [[name, rawHeaders[i + 1] ?? '']] : [],
    );
    const answer: Answer = { status, statusText, headers, body: '' };
    first ??= answer;
    if (isRefusal) refusal = answer;
    if (status === 101) return;
    response.on('data', (chunk: Buffer | string) => {
      if (answer.body.length < MAX_ANSWER) answer.body += chunk.toString();
    });
  };

  const Base = (input.target.protocol === 'https:' ? https.Agent : http.Agent) as typeof http.Agent;
  class Agent extends Base {
    override createConnection(
      _options: unknown,
      callback?: (error: Error | null, stream: Duplex) => void,
    ): undefined {
      input.open().then(
        (socket) => callback?.(null, socket),
        (error: unknown) => {
          problem = error;
          (callback as ((error: unknown) => void) | undefined)?.(error);
        },
      );
    }
  }
  const agent = new Agent({ keepAlive: false });
  // Node calls this for every request, before the headers are sent.
  const internal = agent as unknown as { addRequest: AddRequest };
  const addRequest = internal.addRequest.bind(agent);
  internal.addRequest = (request, ...rest) => {
    if (input.cookies && jar.size > 0) {
      const text = [...jar].map(([name, value]) => (name === '' ? value : `${name}=${value}`));
      request.setHeader('Cookie', text.join('; '));
    }
    active.add(request);
    request.once('response', read);
    request.once('upgrade', read);
    request.once('close', () => {
      active.delete(request);
      if (active.size > 0) return;
      for (const resolve of waiting) resolve();
      waiting = [];
    });
    addRequest(request, ...rest);
  };
  return {
    agent,
    problem: () => problem,
    first: () => first,
    refusal: () => refusal,
    whenIdle: () =>
      active.size === 0
        ? Promise.resolve()
        : new Promise((resolve) => {
            waiting.push(resolve);
          }),
  };
}
