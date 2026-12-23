import { z } from 'zod';
import { authSchema } from './auth.ts';
import {
  documentContentSchema,
  headerListSchema,
  recordNameSchema,
  recordRefSchema,
  variableKeySchema,
  variableSchema,
} from './records.ts';
import { requestContentSchema, requestDataSchema, scriptSchema } from './requests.ts';

const projectId = z.uuid();
const revision = z.number().int().positive();

/**
 * Every change to the contents of a project. The owner's own app and people on the network use
 * the same ones. `base` is the revision that the person saw when they started, which shows
 * whether someone else has changed the same field since.
 */
export const editSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('createFolder'),
    projectId,
    parentId: z.uuid().nullable(),
    name: recordNameSchema,
  }),
  z.strictObject({
    kind: z.literal('createRequest'),
    projectId,
    folderId: z.uuid().nullable(),
    name: recordNameSchema,
    content: requestContentSchema,
  }),
  z.strictObject({
    kind: z.literal('createDocument'),
    projectId,
    name: recordNameSchema,
    content: documentContentSchema,
  }),
  z.strictObject({ kind: z.literal('createEnvironment'), projectId, name: recordNameSchema }),
  z.strictObject({
    kind: z.literal('createVariable'),
    /** Both are null for a global variable. */
    projectId: projectId.nullable(),
    environmentId: z.uuid().nullable(),
    key: variableKeySchema,
    value: variableSchema.shape.value,
    /** Then the value is only kept on the computer where it was typed, encrypted. */
    isSecret: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('createExample'),
    requestId: z.uuid(),
    name: recordNameSchema,
    request: requestDataSchema,
    status: z.number().int(),
    statusText: z.string().max(1_000),
    headers: headerListSchema,
    /** Base64. */
    body: z.string(),
  }),
  z.strictObject({
    kind: z.literal('updateRequest'),
    id: z.uuid(),
    base: revision,
    changes: requestContentSchema.partial().strict(),
  }),
  z.strictObject({
    kind: z.literal('updateDocument'),
    id: z.uuid(),
    base: revision,
    content: documentContentSchema,
  }),
  z.strictObject({
    kind: z.literal('updateAuth'),
    item: z.strictObject({ type: z.enum(['project', 'folder']), id: z.uuid() }),
    base: revision,
    auth: authSchema,
  }),
  z.strictObject({
    kind: z.literal('updateScripts'),
    item: z.strictObject({ type: z.enum(['project', 'folder']), id: z.uuid() }),
    base: revision,
    changes: z.strictObject({ preRequestScript: scriptSchema, testScript: scriptSchema }).partial(),
  }),
  z.strictObject({
    kind: z.literal('updateVariable'),
    id: z.uuid(),
    base: revision,
    changes: variableSchema.pick({ key: true, value: true, enabled: true }).partial().strict(),
  }),
  /** Moves the value into or out of encrypted storage. */
  z.strictObject({ kind: z.literal('setSecret'), id: z.uuid(), isSecret: z.boolean() }),
  z.strictObject({
    kind: z.literal('rename'),
    item: recordRefSchema,
    base: revision,
    name: recordNameSchema,
  }),
  z.strictObject({ kind: z.literal('duplicate'), item: recordRefSchema }),
  z.strictObject({ kind: z.literal('delete'), item: recordRefSchema }),
  z.strictObject({
    kind: z.literal('restore'),
    /** Where the items were. Null for a project itself. */
    projectId: projectId.nullable(),
    items: z.array(recordRefSchema).max(100_000),
  }),
  z.strictObject({
    kind: z.literal('move'),
    item: recordRefSchema,
    /** Null puts a project at the top level. */
    parent: recordRefSchema.nullable(),
    /** The sibling that will follow the item, or null to put it last. */
    beforeId: z.uuid().nullable(),
  }),
]);
export type Edit = z.infer<typeof editSchema>;
/** What a create or duplicate made, or everything that was deleted. */
export type EditResult = z.infer<typeof recordRefSchema>[];
