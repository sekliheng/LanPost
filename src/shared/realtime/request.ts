import { z } from 'zod';
import { fileRefSchema } from '../fileRef.ts';

export const requestTypes = ['http', 'websocket'] as const;
export type RequestType = (typeof requestTypes)[number];

export const typeLabels: Record<RequestType, string> = { http: 'HTTP', websocket: 'WebSocket' };

export const MAX_ATTEMPTS = 1_000;
export const retrySchema = z.object({
  /** Connects again after the connection was lost. */
  enabled: z.boolean(),
  maxAttempts: z.number().int().min(1).max(MAX_ATTEMPTS),
});
export type Retry = z.infer<typeof retrySchema>;

export const MAX_MESSAGE_MB = 200;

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

const websocketMessage = z.object({ type: z.literal('websocket'), payload: payloadSchema });

/** What can be sent over an open connection. */
export const outgoingSchema = z.discriminatedUnion('type', [websocketMessage]);
export type Outgoing = z.infer<typeof outgoingSchema>;

const named = {
  id: z.uuid(),
  name: z.string().trim().min(1, 'Enter a name.').max(200, 'Use 200 characters or fewer.'),
};
/** A message that is kept with its request, to send it again. */
export const savedMessageSchema = z.discriminatedUnion('type', [websocketMessage.extend(named)]);
export type SavedMessage = z.infer<typeof savedMessageSchema>;

/** For lists and comparisons. */
export const describePayload = (payload: Payload): string =>
  payload.format === 'file' ? `File ${payload.file?.fileName ?? '(none chosen)'}` : payload.text;
