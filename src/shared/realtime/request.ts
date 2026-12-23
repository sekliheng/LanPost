import { z } from 'zod';
import { fileRefSchema } from '../fileRef.ts';
import { authPayloadSchema, emptyAuthPayload } from './authPayload.ts';

export const requestTypes = ['http', 'websocket', 'socketio'] as const;
export type RequestType = (typeof requestTypes)[number];

export const typeLabels: Record<RequestType, string> = {
  http: 'HTTP',
  websocket: 'WebSocket',
  socketio: 'Socket.IO',
};

export const MAX_ATTEMPTS = 1_000;
export const retrySchema = z.object({
  /** Connects again after the connection was lost. */
  enabled: z.boolean(),
  maxAttempts: z.number().int().min(1).max(MAX_ATTEMPTS),
});
export type Retry = z.infer<typeof retrySchema>;

export const MAX_MESSAGE_MB = 200;

export const socketioVersions = ['v4', 'v3', 'v2'] as const;
export const socketioVersionLabels: Record<(typeof socketioVersions)[number], string> = {
  v4: 'Version 4',
  v3: 'Version 3',
  v2: 'Version 2',
};
export const transportLabels = {
  both: 'Polling, then WebSocket',
  polling: 'Polling only',
  websocket: 'WebSocket only',
} as const;

/** Settings that only one type of request has. The type of a request never changes. */
export const connectionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('http') }),
  z.object({
    type: z.literal('websocket'),
    /** Separated by commas. */
    subprotocols: z.string(),
    /** Larger messages from the server end the connection. */
    maxMessageMb: z.number().int().min(1).max(MAX_MESSAGE_MB),
    /** 0 turns it off. */
    pingSeconds: z.number().int().min(0).max(3_600),
    retry: retrySchema,
  }),
  z.object({
    type: z.literal('socketio'),
    /** Of the client. Versions 3 and 4 cannot talk to a server of version 2. */
    version: z.enum(socketioVersions),
    /** Empty means the path of the URL. */
    namespace: z.string(),
    /** Where the server answers handshakes. */
    path: z.string(),
    transports: z.enum(['both', 'polling', 'websocket']),
    /** Version 2 does not have it. */
    authPayload: authPayloadSchema,
    /** Shows every event. Otherwise only those in the list of the request. */
    allEvents: z.boolean(),
    retry: retrySchema,
  }),
]);
export type Connection = z.infer<typeof connectionSchema>;
export type ConnectionOf<T extends RequestType> = Extract<Connection, { type: T }>;

const noRetry: Retry = { enabled: false, maxAttempts: 10 };

export const emptyConnections: { [T in RequestType]: ConnectionOf<T> } = {
  http: { type: 'http' },
  websocket: {
    type: 'websocket',
    subprotocols: '',
    maxMessageMb: 100,
    pingSeconds: 0,
    retry: noRetry,
  },
  socketio: {
    type: 'socketio',
    version: 'v4',
    namespace: '',
    path: '/socket.io',
    transports: 'both',
    authPayload: emptyAuthPayload,
    allEvents: true,
    retry: noRetry,
  },
};

const withText = <T extends string>(format: T) =>
  z.object({ format: z.literal(format), text: z.string() });

export const payloadSchema = z.discriminatedUnion('format', [
  withText('text'),
  withText('json'),
  /** Both are sent as binary data. */
  withText('base64'),
  withText('hex'),
  z.object({ format: z.literal('file'), file: fileRefSchema.nullable() }),
]);
export type Payload = z.infer<typeof payloadSchema>;
export type PayloadFormat = Payload['format'];

export const formatLabels: Record<PayloadFormat, string> = {
  text: 'Text',
  json: 'JSON',
  base64: 'Binary (Base64)',
  hex: 'Binary (hex)',
  file: 'File',
};

/** What a request listens to, apart from its connection. */
export const listenerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('socketio'),
    id: z.uuid(),
    event: z.string().max(1_000),
    enabled: z.boolean(),
  }),
]);
export type Listener = z.infer<typeof listenerSchema>;

export const MAX_ARGUMENTS = 20;
export const MAX_ACK_SECONDS = 3_600;

const websocketMessage = z.object({ type: z.literal('websocket'), payload: payloadSchema });

const socketioMessage = z.object({
  type: z.literal('socketio'),
  event: z.string().max(1_000),
  args: z.array(payloadSchema).max(MAX_ARGUMENTS),
  /** Asks the server to confirm. */
  ack: z.object({
    enabled: z.boolean(),
    timeoutSeconds: z.number().int().min(1).max(MAX_ACK_SECONDS),
  }),
});

/** What can be sent over an open connection. */
export const outgoingSchema = z.discriminatedUnion('type', [websocketMessage, socketioMessage]);
export type Outgoing = z.infer<typeof outgoingSchema>;
export type OutgoingOf<T extends Outgoing['type']> = Extract<Outgoing, { type: T }>;

const emptyPayload: Payload = { format: 'json', text: '' };
export const emptyOutgoing: { [T in Outgoing['type']]: OutgoingOf<T> } = {
  websocket: { type: 'websocket', payload: emptyPayload },
  socketio: {
    type: 'socketio',
    event: '',
    args: [emptyPayload],
    ack: { enabled: false, timeoutSeconds: 5 },
  },
};

/** The parts of a message that hold its content. */
export const payloadsOf = (message: Outgoing): readonly Payload[] =>
  message.type === 'websocket' ? [message.payload] : message.args;

/** The same message with other contents. */
export function mapPayloads<T extends Outgoing>(message: T, change: (p: Payload) => Payload): T {
  return message.type === 'websocket'
    ? { ...message, payload: change(message.payload) }
    : { ...message, args: message.args.map(change) };
}

const named = {
  id: z.uuid(),
  name: z.string().trim().min(1, 'Enter a name.').max(200, 'Use 200 characters or fewer.'),
};
/** A message that is kept with its request, to send it again. */
export const savedMessageSchema = z.discriminatedUnion('type', [
  websocketMessage.extend(named),
  socketioMessage.extend(named),
]);
export type SavedMessage = z.infer<typeof savedMessageSchema>;

/** For lists and comparisons. */
export const describePayload = (payload: Payload): string =>
  payload.format === 'file' ? `File ${payload.file?.fileName ?? '(none chosen)'}` : payload.text;

/** The name of the event, and the start of what goes with it. */
export const describeMessage = (message: Outgoing): string =>
  message.type === 'websocket'
    ? describePayload(message.payload)
    : [message.event, ...message.args.map(describePayload)].join(' ').trim();
