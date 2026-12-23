import { z } from 'zod';
import { fileRefSchema } from '../fileRef.ts';
import { authPayloadSchema, emptyAuthPayload } from './authPayload.ts';

export const requestTypes = ['http', 'websocket', 'socketio', 'mqtt'] as const;
export type RequestType = (typeof requestTypes)[number];

export const typeLabels: Record<RequestType, string> = {
  http: 'HTTP',
  websocket: 'WebSocket',
  socketio: 'Socket.IO',
  mqtt: 'MQTT',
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

const withText = <T extends string>(format: T) =>
  z.object({ format: z.literal(format), text: z.string() });
const textPayloads = [
  withText('text'),
  withText('json'),
  /** Both are sent as binary data. */
  withText('base64'),
  withText('hex'),
] as const;

export const payloadSchema = z.discriminatedUnion('format', [
  ...textPayloads,
  z.object({ format: z.literal('file'), file: fileRefSchema.nullable() }),
]);
export type Payload = z.infer<typeof payloadSchema>;
export type PayloadFormat = Payload['format'];

export const mqttVersions = ['5.0', '3.1.1'] as const;
export type MqttVersion = (typeof mqttVersions)[number];
export const mqttVersionLabels: Record<MqttVersion, string> = {
  '5.0': 'Version 5.0',
  '3.1.1': 'Version 3.1.1',
};
const topicSchema = z.string().max(65_535);
export const qosSchema = z.literal([0, 1, 2]);
export type Qos = z.infer<typeof qosSchema>;
export const qosLabels: Record<Qos, string> = {
  0: 'QoS 0: at most once',
  1: 'QoS 1: at least once',
  2: 'QoS 2: exactly once',
};
/** The largest number that MQTT has room for. As a session expiry, it means never. */
export const MAX_SECONDS = 4_294_967_295;
const secondsSchema = z.number().int().min(0).max(MAX_SECONDS);

export const willSchema = z.object({
  enabled: z.boolean(),
  topic: topicSchema,
  /** A file could be gone or changed by the time the broker needs it. */
  payload: z.discriminatedUnion('format', textPayloads),
  qos: qosSchema,
  retain: z.boolean(),
});
export type Will = z.infer<typeof willSchema>;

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
  z.object({
    type: z.literal('mqtt'),
    version: z.enum(mqttVersions),
    /** Empty means one that is made on each computer. */
    clientId: z.string().max(65_535),
    /** Forgets what the broker kept from an earlier session. */
    clean: z.boolean(),
    /** 0 turns it off. */
    keepAliveSeconds: z.number().int().min(0).max(65_535),
    /** How long the broker keeps the session after the end. Only for 5.0. */
    sessionExpirySeconds: secondsSchema,
    will: willSchema,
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
  mqtt: {
    type: 'mqtt',
    version: '5.0',
    clientId: '',
    clean: true,
    keepAliveSeconds: 60,
    sessionExpirySeconds: 0,
    will: {
      ...{ enabled: false, topic: '', payload: { format: 'text', text: '' } },
      ...{ qos: 0, retain: false },
    },
    retry: noRetry,
  },
};

export const formatLabels: Record<PayloadFormat, string> = {
  text: 'Text',
  json: 'JSON',
  base64: 'Binary (Base64)',
  hex: 'Binary (hex)',
  file: 'File',
};

/** Marks the messages of a subscription. The names are shown to users. */
export const subscriptionColors = ['teal', 'green', 'blue', 'amber', 'purple', 'red'] as const;
export type SubscriptionColor = (typeof subscriptionColors)[number];

/** What a request listens to, apart from its connection. */
export const listenerSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('socketio'),
    id: z.uuid(),
    event: z.string().max(1_000),
    enabled: z.boolean(),
  }),
  z.object({
    type: z.literal('mqtt'),
    id: z.uuid(),
    /** Can have wildcards. */
    topic: topicSchema,
    qos: qosSchema,
    enabled: z.boolean(),
    color: z.enum(subscriptionColors),
    description: z.string().max(1_000),
  }),
]);
export type Listener = z.infer<typeof listenerSchema>;
export type ListenerOf<T extends Listener['type']> = Extract<Listener, { type: T }>;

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

export const MAX_USER_PROPERTIES = 100;
const mqttMessage = z.object({
  type: z.literal('mqtt'),
  topic: topicSchema,
  payload: payloadSchema,
  qos: qosSchema,
  /** The broker keeps it for those who subscribe later. */
  retain: z.boolean(),
  /** Only sent with version 5.0. Empty ones are left out. */
  properties: z.object({
    contentType: z.string().max(1_000),
    responseTopic: topicSchema,
    correlationData: z.string().max(10_000),
    /** 0 means that it stays valid. */
    expirySeconds: secondsSchema,
    user: z
      .array(z.object({ key: z.string().max(1_000), value: z.string().max(10_000) }))
      .max(MAX_USER_PROPERTIES),
  }),
});
export type MqttProperties = z.infer<typeof mqttMessage>['properties'];

/** What can be sent over an open connection. */
export const outgoingSchema = z.discriminatedUnion('type', [
  websocketMessage,
  socketioMessage,
  mqttMessage,
]);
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
  mqtt: {
    ...{ type: 'mqtt', topic: '', payload: emptyPayload, qos: 0, retain: false },
    properties: {
      ...{ contentType: '', responseTopic: '', correlationData: '', expirySeconds: 0, user: [] },
    },
  },
};

/** The parts of a message that hold its content. */
export const payloadsOf = (message: Outgoing): readonly Payload[] =>
  message.type === 'socketio' ? message.args : [message.payload];

/** The same message with other contents. */
export function mapPayloads<T extends Outgoing>(message: T, change: (p: Payload) => Payload): T {
  return message.type === 'socketio'
    ? { ...message, args: message.args.map(change) }
    : { ...message, payload: change(message.payload) };
}

const named = {
  id: z.uuid(),
  name: z.string().trim().min(1, 'Enter a name.').max(200, 'Use 200 characters or fewer.'),
};
/** A message that is kept with its request, to send it again. */
export const savedMessageSchema = z.discriminatedUnion('type', [
  websocketMessage.extend(named),
  socketioMessage.extend(named),
  mqttMessage.extend(named),
]);
export type SavedMessage = z.infer<typeof savedMessageSchema>;

/** For lists and comparisons. */
export const describePayload = (payload: Payload): string =>
  payload.format === 'file' ? `File ${payload.file?.fileName ?? '(none chosen)'}` : payload.text;

/** The event or topic, and what goes with it. */
export function describeMessage(message: Outgoing): string {
  const name = message.type === 'socketio' ? [message.event] : [];
  const topic = message.type === 'mqtt' ? [message.topic] : [];
  return [...name, ...topic, ...payloadsOf(message).map(describePayload)].join(' ').trim();
}
