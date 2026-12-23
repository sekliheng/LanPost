import { z } from 'zod';

/** Fields every stored record carries. LAN sync relies on them. */
export const recordMetaSchema = z.object({
  id: z.uuid(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  updatedBy: z.uuid(),
  revision: z.number().int().positive(),
  deletedAt: z.number().int().nullable(),
});
export type RecordMeta = z.infer<typeof recordMetaSchema>;

export const recordNameSchema = z
  .string()
  .trim()
  .min(1, 'Enter a name.')
  .max(200, 'Use 200 characters or fewer.');

export const workspaceSchema = recordMetaSchema.extend({
  name: recordNameSchema,
  description: z.string(),
  position: z.number(),
});
export type Workspace = z.infer<typeof workspaceSchema>;

export const changeOperationSchema = z.enum(['create', 'update', 'delete', 'restore']);
export type ChangeOperation = z.infer<typeof changeOperationSchema>;
