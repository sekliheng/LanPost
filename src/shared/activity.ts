import { z } from 'zod';
import { recordRefSchema } from './records.ts';

export const activityEntrySchema = z.object({
  id: z.number().int(),
  at: z.number(),
  by: z.object({ deviceId: z.uuid(), name: z.string().max(60).nullable() }),
  action: z.enum(['created', 'changed', 'moved', 'deleted', 'restored']),
  item: recordRefSchema,
  /** Null if the item is no longer in this project. */
  name: z.string().max(200).nullable(),
  /** Which fields changed. Never their values. */
  fields: z.array(z.string().max(60)).max(40),
  /** How many other items the same action covered. */
  others: z.number().int(),
});
export type ActivityEntry = z.infer<typeof activityEntrySchema>;
export const activitySchema = z.array(activityEntrySchema).max(500);
