import type { Failure } from '../../shared/http.ts';
import type { RequestData } from '../../shared/requests.ts';
import type { HeaderList } from '../../shared/records.ts';
import type { Outgoing } from '../../shared/realtime/request.ts';
import type { Cookies, Network } from '../http/engine.ts';
import { InputError } from '../http/errors.ts';

/** Why a connection that was open has ended. */
export interface Ending {
  title: string;
  details: string;
  /** Null if it ended as it should. */
  failure: Failure | null;
  /** Whether another try would only fail again. */
  isFinal: boolean;
}

/** What an adapter tells while its connection is open. */
export interface LinkEvents {
  received(data: Buffer, isBinary: boolean): void;
  /** Once, after which nothing else follows. */
  ended(ending: Ending): void;
}

/** What is needed to connect. Variables are filled in already. */
export interface LinkInput {
  request: RequestData;
  credentials: HeaderList;
  network: Network;
  cookies: Cookies;
  signal: AbortSignal;
  events: LinkEvents;
}

export interface CloseWith {
  code?: number | undefined;
  reason?: string | undefined;
}

/** A message with its content ready to go. */
export interface ReadyMessage {
  type: Outgoing['type'];
  data: Buffer;
  isBinary: boolean;
}

/** An open connection of any type. */
export interface Link {
  /** For the timeline: what was agreed. */
  details: string;
  info: [label: string, value: string][];
  send(message: ReadyMessage): Promise<void>;
  /** Says goodbye. The end is told by `ended`. */
  close(how: CloseWith): void;
  /** Ends it at once. */
  destroy(): void;
}

/** The server answered, but does not let us in. */
export class RefusedError extends InputError {
  override name = 'RefusedError';
  readonly isFinal: boolean;
  /** The answer in full, for the timeline. */
  readonly answer: string;

  constructor(title: string, hints: string[], { isFinal = false, answer = '', detail = '' } = {}) {
    super('network', title, detail, hints);
    this.isFinal = isFinal;
    this.answer = answer;
  }
}

export const writeHeaders = (headers: HeaderList): string =>
  headers.map(([name, value]) => `${name}: ${value}`).join('\n');
