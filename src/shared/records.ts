import { z } from 'zod';
import { authSchema } from './auth.ts';
import { requestContentSchema, requestDataSchema, scriptSchema } from './requests.ts';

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

/** Scripts of a project or folder run for every request in it. */
const scripts = { preRequestScript: scriptSchema, testScript: scriptSchema };

export const workspaceSchema = named.extend({ description: z.string() });
export type Workspace = z.infer<typeof workspaceSchema>;

export const projectSchema = named.extend({
  workspaceId: z.uuid(),
  /** Set if this is a copy of a project that someone else shares with us. */
  hostPeerId: z.uuid().nullable(),
  description: z.string(),
  auth: authSchema,
  ...scripts,
});
export type Project = z.infer<typeof projectSchema>;

export const folderSchema = named.extend({
  projectId: z.uuid(),
  parentId: z.uuid().nullable(),
  description: z.string(),
  auth: authSchema,
  ...scripts,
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
  request: requestDataSchema,
  status: z.number().int(),
  statusText: z.string(),
  headers: headerListSchema,
});
export type Example = z.infer<typeof exampleSchema>;

export const MAX_DOCUMENT = 1_000_000;
export const documentContentSchema = z
  .string()
  .max(MAX_DOCUMENT, 'A document can hold up to 1 million characters. Split it into several.');

/** A page of Markdown. */
export const documentSchema = named.extend({
  /** Null if someone shares only this document with us, without its project. */
  projectId: z.uuid().nullable(),
  /** Set only in that case, like the next one. In a project, the project tells. */
  hostPeerId: z.uuid().nullable(),
  workspaceId: z.uuid().nullable(),
  content: documentContentSchema,
});
export type DocumentRecord = z.infer<typeof documentSchema>;

export const environmentSchema = named.extend({ projectId: z.uuid() });
export type Environment = z.infer<typeof environmentSchema>;

export const variableKeySchema = z
  .string()
  .trim()
  .max(200, 'Use 200 characters or fewer.')
  .regex(/^([^{}$][^{}]*)?$/, 'A name cannot contain braces or start with "$".');

export const variableSchema = recordMetaSchema.extend({
  scope: z.enum(['global', 'project', 'environment']),
  projectId: z.uuid().nullable(),
  environmentId: z.uuid().nullable(),
  key: variableKeySchema,
  /** The shared value. Always empty for a secret. */
  value: z.string().max(1_000_000),
  isSecret: z.boolean(),
  enabled: z.boolean(),
  position: z.number(),
});
export type Variable = z.infer<typeof variableSchema>;

/** A variable that a script made here. Others who work on the project do not get it. */
export const scriptVariableSchema = z.object({
  /** The environment or project it belongs to. */
  ownerId: z.uuid(),
  key: variableKeySchema,
  /** Null for a secret, whose value is not told. */
  value: z.string().nullable(),
});
export type ScriptVariable = z.infer<typeof scriptVariableSchema>;

/** This computer's own value for a variable. Of a secret, only its existence is told. */
export const localVariableSchema = z.discriminatedUnion('kind', [
  z.object({ variableId: z.uuid(), kind: z.literal('plain'), value: z.string() }),
  z.object({ variableId: z.uuid(), kind: z.literal('secret') }),
  z.object({ variableId: z.uuid(), kind: z.literal('none') }),
]);
export type LocalVariable = z.infer<typeof localVariableSchema>;

export const changeOperationSchema = z.enum(['create', 'update', 'delete', 'restore']);
export type ChangeOperation = z.infer<typeof changeOperationSchema>;

const change = <T extends string, S extends z.ZodType>(type: T, record: S) =>
  z.object({
    recordType: z.literal(type),
    operation: changeOperationSchema,
    /** Place in the change log. 0 for copies of what someone else shares. */
    seq: z.number().int(),
    record,
  });

export const recordChangeSchema = z.discriminatedUnion('recordType', [
  change('workspace', workspaceSchema),
  change('project', projectSchema),
  change('folder', folderSchema),
  change('request', requestSchema),
  change('example', exampleSchema),
  change('document', documentSchema),
  change('environment', environmentSchema),
  change('variable', variableSchema),
]);
export type RecordChange = z.infer<typeof recordChangeSchema>;
export type RecordTypeName = RecordChange['recordType'];

export const recordRefSchema = z.strictObject({
  type: z.enum(['project', 'folder', 'request', 'example', 'document', 'environment', 'variable']),
  id: z.uuid(),
});
export type RecordRef = z.infer<typeof recordRefSchema>;

export const librarySchema = z.object({
  workspaces: z.array(workspaceSchema),
  projects: z.array(projectSchema),
  folders: z.array(folderSchema),
  requests: z.array(requestSchema),
  examples: z.array(exampleSchema),
  documents: z.array(documentSchema),
  environments: z.array(environmentSchema),
  variables: z.array(variableSchema),
  localVariables: z.array(localVariableSchema),
  scriptVariables: z.array(scriptVariableSchema),
});
/** Everything the UI keeps in memory, for all workspaces. */
export type Library = z.infer<typeof librarySchema>;
