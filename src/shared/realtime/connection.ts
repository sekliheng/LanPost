import { z } from 'zod';
import { failureSchema } from '../http.ts';
import { subscriptionColors } from './request.ts';

export const phaseSchema = z.enum([
  'disconnected',
  'connecting',
  'connected',
  'reconnecting',
  'disconnecting',
  'error',
]);
export type Phase = z.infer<typeof phaseSchema>;

export const phaseLabels: Record<Phase, string> = {
  disconnected: 'Disconnected',
  connecting: 'Connecting',
  connected: 'Connected',
  reconnecting: 'Reconnecting',
  disconnecting: 'Disconnecting',
  error: 'Error',
};

/** Whether something would be cut off by closing the tab. */
export const isOpenPhase = (phase: Phase): boolean => phase !== 'disconnected' && phase !== 'error';

export const connectionStatusSchema = z.object({
  phase: phaseSchema,
  /** When this phase started. */
  since: z.number(),
  /** While reconnecting. */
  retry: z
    .object({ attempt: z.number().int(), maxAttempts: z.number().int(), at: z.number() })
    .nullable(),
  /** What was agreed with the server, such as the subprotocol. */
  info: z.array(z.tuple([z.string(), z.string()])),
  /** Why it failed or was lost. */
  failure: failureSchema.nullable(),
  /** For MQTT: what the broker made of each subscription, by the ID of the subscription. */
  subscriptions: z.array(
    z.object({
      id: z.uuid(),
      /** What was granted. Null if it was refused, or if nothing was asked. */
      qos: z.number().int().nullable(),
      problem: z.string().nullable(),
    }),
  ),
});
export type SubscriptionState = z.infer<typeof connectionStatusSchema>['subscriptions'][number];
export type ConnectionStatus = z.infer<typeof connectionStatusSchema>;

export const PREVIEW_LENGTH = 300;
/** Longer messages are cut in the window. The file has all of it. */
export const MAX_SHOWN_MESSAGE = 1_000_000;

export const logEntrySchema = z.object({
  /** Counts up within one log. */
  seq: z.number().int(),
  at: z.number(),
  kind: z.enum(['sent', 'received', 'system']),
  isError: z.boolean(),
  isBinary: z.boolean(),
  size: z.number().int(),
  /** The start, in one line. The title of a system event. */
  preview: z.string(),
  /** The event or topic that a message belongs to, for types that have them. */
  event: z.string().nullable(),
  /** Short remarks, such as “2 arguments”. */
  tags: z.array(z.string()),
  /** The message that this answers. */
  replyTo: z.number().int().nullable(),
  /** Of the subscription that it came through. */
  color: z.enum(subscriptionColors).nullable(),
  /** What came with the message besides its content, such as its content type. */
  facts: z.array(z.tuple([z.string(), z.string()])),
});
export type LogEntry = z.infer<typeof logEntrySchema>;
export type LogKind = LogEntry['kind'];

export const connectionSnapshotSchema = z.object({
  tabId: z.uuid(),
  status: connectionStatusSchema,
  entries: z.array(logEntrySchema),
  /** How many older messages were removed to stay within the limits. */
  dropped: z.number().int(),
});
export type ConnectionSnapshot = z.infer<typeof connectionSnapshotSchema>;

export const messageDetailSchema = z.object({
  data: z.instanceof(Uint8Array),
  /** Only the start is in `data`. */
  isCut: z.boolean(),
});
export type MessageDetail = z.infer<typeof messageDetailSchema>;
