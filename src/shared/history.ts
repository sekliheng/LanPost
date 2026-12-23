import { z } from 'zod';
import { requestTypes } from './realtime/request.ts';
import { requestContentSchema } from './requests.ts';

export const historyEntrySchema = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  requestId: z.uuid().nullable(),
  sentAt: z.number().int(),
  type: z.enum(requestTypes),
  /** The short mark in the list. For HTTP it is the method. */
  method: z.string(),
  url: z.string(),
  status: z.number().int().nullable(),
  /** Short reason, when no response came back. */
  error: z.string().nullable(),
  /** Of a connection, how long it lasted. */
  durationMs: z.number().nullable(),
  sizeBytes: z.number().int().nullable(),
});
export type HistoryEntry = z.infer<typeof historyEntrySchema>;

export const historyDetailSchema = historyEntrySchema.extend({ request: requestContentSchema });
