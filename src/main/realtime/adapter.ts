import type { Failure } from '../../shared/http.ts';
import type { RequestData } from '../../shared/requests.ts';
import type { HeaderList } from '../../shared/records.ts';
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

/** What a message has besides its content. */
export interface MessageMarks {
  /** The name of the event it belongs to. */
  event?: string;
  /** Short remarks, such as "2 arguments". */
  tags?: string[];
  /** The number of the message that this answers. */
  replyTo?: number;
}

export interface Note extends Pick<MessageMarks, 'replyTo'> {
  title: string;
  details?: string;
  isError?: boolean;
}

/** What an adapter tells while its connection is open. */
export interface LinkEvents {
  received(data: Buffer, isBinary: boolean, marks?: MessageMarks): void;
  /** Something to know about the connection, which goes on. */
  note(note: Note): void;
  /** What was agreed with the server has changed. */
  info(info: Link['info']): void;
  /** Once, after which nothing else follows. */
  ended(ending: Ending): void;
}

/** What is needed to connect. Variables are filled in already. */
export interface LinkInput {
  request: RequestData;
  credentials: HeaderList;
  network: Network;
  cookies: Cookies;
  /** For Socket.IO: who we are. */
  authPayload: object | undefined;
  /** Names of the events to show. Null means all. */
  listensTo: ReadonlySet<string> | null;
  signal: AbortSignal;
  events: LinkEvents;
}

export interface CloseWith {
  code?: number | undefined;
  reason?: string | undefined;
}

/** A message with its content ready to go. */
export type ReadyMessage =
  | { type: 'websocket'; data: Buffer; isBinary: boolean }
  | {
      type: 'socketio';
      event: string;
      args: unknown[];
      /** How long to wait for an acknowledgement. Null if none is wanted. */
      ackMs: number | null;
    };

/** An open connection of any type. */
export interface Link {
  /** For the timeline: what was agreed. */
  details: string;
  info: [label: string, value: string][];
  /** `seq` is the number of the message in the log, for what follows from it. */
  send(message: ReadyMessage, seq: number): Promise<void>;
  /** Changes which events are shown, if there is a choice. */
  listen?(names: ReadonlySet<string> | null): void;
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
