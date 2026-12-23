import type { Failure } from '../../shared/http.ts';
import type { LogEntry, SubscriptionState } from '../../shared/realtime/connection.ts';
import type {
  Listener,
  MqttProperties,
  Qos,
  SubscriptionColor,
  Will,
} from '../../shared/realtime/request.ts';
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

/** Something that came with a message, such as its content type. */
export type Fact = LogEntry['facts'][number];

/** What a message has besides its content. */
export interface MessageMarks {
  /** The name of the event or topic it belongs to. */
  event?: string;
  /** Short remarks, such as "2 arguments". */
  tags?: string[];
  /** The number of the message that this answers. */
  replyTo?: number;
  facts?: Fact[];
  color?: SubscriptionColor;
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
  /** There is more to say about a message that was sent. */
  tags(seq: number, tags: string[]): void;
  subscriptions(states: SubscriptionState[]): void;
  /** What was agreed with the server has changed. */
  info(info: Link['info']): void;
  /** Once, after which nothing else follows. */
  ended(ending: Ending): void;
}

/** An entry of the list, with variables filled in. */
export type LiveListener = Listener & {
  /** Why it cannot be used. */
  problem?: string;
};

/** What is needed to connect. Variables are filled in already. */
export interface LinkInput {
  request: RequestData;
  credentials: HeaderList;
  network: Network;
  cookies: Cookies;
  /** For Socket.IO: who we are. */
  authPayload: object | undefined;
  listeners: readonly LiveListener[];
  /** For MQTT, which has no headers to put it in. */
  login: { username: string; password: string } | undefined;
  /** For MQTT, if there is one. */
  will: (Pick<Will, 'topic' | 'qos' | 'retain'> & { data: Buffer }) | undefined;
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
    }
  | {
      type: 'mqtt';
      topic: string;
      data: Buffer;
      isBinary: boolean;
      qos: Qos;
      retain: boolean;
      properties: MqttProperties;
    };

/** An open connection of any type. */
export interface Link {
  /** For the timeline: what was agreed. */
  details: string;
  info: [label: string, value: string][];
  /** `seq` is the number of the message in the log, for what follows from it. */
  send(message: ReadyMessage, seq: number): Promise<void>;
  /** Changes what is listened to, if there is a choice. */
  listen?(listeners: readonly LiveListener[], allEvents: boolean): void;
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
