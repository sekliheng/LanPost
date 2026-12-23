import { z } from 'zod';
import { requestContentSchema } from './requests.ts';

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

const named = recordMetaSchema.extend({ name: recordNameSchema, position: z.number() });

export const workspaceSchema = named.extend({ description: z.string() });
export type Workspace = z.infer<typeof workspaceSchema>;

export const projectSchema = named.extend({ workspaceId: z.uuid(), description: z.string() });
export type Project = z.infer<typeof projectSchema>;

export const folderSchema = named.extend({
  projectId: z.uuid(),
  parentId: z.uuid().nullable(),
  description: z.string(),
});
export type Folder = z.infer<typeof folderSchema>;

export const requestSchema = named.extend({
  projectId: z.uuid(),
  folderId: z.uuid().nullable(),
  ...requestContentSchema.shape,
});
export type RequestRecord = z.infer<typeof requestSchema>;

export const headerListSchema = z.array(z.tuple([z.string(), z.string()]));
export type HeaderList = z.infer<typeof headerListSchema>;

/** A saved response. The body is loaded separately because it can be large. */
export const exampleSchema = named.extend({
  requestId: z.uuid(),
  request: requestContentSchema,
  status: z.number().int(),
  statusText: z.string(),
  headers: headerListSchema,
});
export type Example = z.infer<typeof exampleSchema>;

export const changeOperationSchema = z.enum(['create', 'update', 'delete', 'restore']);
export type ChangeOperation = z.infer<typeof changeOperationSchema>;

const change = <T extends string, S extends z.ZodType>(type: T, record: S) =>
  z.object({
    recordType: z.literal(type),
    operation: changeOperationSchema,
    seq: z.number().int(),
    record,
  });

export const recordChangeSchema = z.discriminatedUnion('recordType', [
  change('workspace', workspaceSchema),
  change('project', projectSchema),
  change('folder', folderSchema),
  change('request', requestSchema),
  change('example', exampleSchema),
]);
export type RecordChange = z.infer<typeof recordChangeSchema>;
export type RecordTypeName = RecordChange['recordType'];

export const recordRefSchema = z.strictObject({
  type: z.enum(['project', 'folder', 'request', 'example']),
  id: z.uuid(),
});
export type RecordRef = z.infer<typeof recordRefSchema>;

export const librarySchema = z.object({
  workspaces: z.array(workspaceSchema),
  projects: z.array(projectSchema),
  folders: z.array(folderSchema),
  requests: z.array(requestSchema),
  examples: z.array(exampleSchema),
});
/** Everything shown in the sidebar, for all workspaces. */
export type Library = z.infer<typeof librarySchema>;
