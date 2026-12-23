import { z } from 'zod';
import { sendResultSchema } from './http.ts';
import { historyDetailSchema, historyEntrySchema } from './history.ts';
import {
  exampleSchema,
  folderSchema,
  librarySchema,
  projectSchema,
  recordChangeSchema,
  recordNameSchema,
  recordRefSchema,
  requestSchema,
  workspaceSchema,
} from './records.ts';
import { fileRefSchema, requestContentSchema } from './requests.ts';
import { settingsSchema } from './settings.ts';
import { savedTabsSchema } from './tabs.ts';

const nothing = z.undefined();
const noAnswer = z.void();
const byId = z.strictObject({ id: z.uuid() });
const byWorkspace = z.strictObject({ workspaceId: z.uuid() });
const place = { projectId: z.uuid(), folderId: z.uuid().nullable() };

export const appInfoSchema = z.object({
  version: z.string(),
  platform: z.string(),
  profile: z.string(),
  dataFolder: z.string(),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

/** Which secret in settings a password belongs to. */
export const settingsSecretSchema = z.union([
  z.strictObject({ kind: z.literal('proxy') }),
  z.strictObject({ kind: z.literal('certificate'), id: z.uuid() }),
]);
export type SettingsSecret = z.infer<typeof settingsSecretSchema>;

/** Every call the renderer can make. Main validates both directions against this. */
export const ipcContract = {
  'app:info': { input: nothing, output: appInfoSchema },
  'library:get': { input: nothing, output: librarySchema },

  'workspaces:create': {
    input: z.strictObject({ name: recordNameSchema }),
    output: workspaceSchema,
  },
  'workspaces:rename': {
    input: z.strictObject({ id: z.uuid(), name: recordNameSchema }),
    output: workspaceSchema,
  },
  'workspaces:delete': { input: byId, output: workspaceSchema },
  'workspaces:restore': { input: byId, output: workspaceSchema },

  'projects:create': {
    input: z.strictObject({ workspaceId: z.uuid(), name: recordNameSchema }),
    output: projectSchema,
  },
  'folders:create': {
    input: z.strictObject({
      projectId: z.uuid(),
      parentId: z.uuid().nullable(),
      name: recordNameSchema,
    }),
    output: folderSchema,
  },
  'requests:create': {
    input: z.strictObject({ ...place, name: recordNameSchema, content: requestContentSchema }),
    output: requestSchema,
  },
  'requests:update': {
    input: z.strictObject({ id: z.uuid(), changes: requestContentSchema.partial().strict() }),
    output: requestSchema,
  },
  'examples:create': {
    input: z.strictObject({
      requestId: z.uuid(),
      name: recordNameSchema,
      request: requestContentSchema,
      responseId: z.uuid(),
    }),
    output: exampleSchema,
  },
  'examples:body': { input: byId, output: z.instanceof(Uint8Array) },

  'tree:rename': {
    input: z.strictObject({ item: recordRefSchema, name: recordNameSchema }),
    output: noAnswer,
  },
  'tree:duplicate': { input: recordRefSchema, output: recordRefSchema },
  'tree:delete': { input: recordRefSchema, output: z.array(recordRefSchema) },
  'tree:restore': { input: z.array(recordRefSchema), output: noAnswer },
  'tree:move': {
    input: z.strictObject({
      item: recordRefSchema,
      /** Null puts a project at the top level. */
      parent: recordRefSchema.nullable(),
      /** The sibling that will follow the item, or null to put it last. */
      beforeId: z.uuid().nullable(),
    }),
    output: noAnswer,
  },

  'tabs:get': { input: byWorkspace, output: savedTabsSchema },
  'tabs:save': {
    input: z.strictObject({ workspaceId: z.uuid(), saved: savedTabsSchema }),
    output: noAnswer,
  },

  'http:send': {
    input: z.strictObject({
      sendId: z.uuid(),
      tabId: z.uuid(),
      workspaceId: z.uuid(),
      requestId: z.uuid().nullable(),
      request: requestContentSchema,
    }),
    output: sendResultSchema,
  },
  'http:cancel': { input: z.strictObject({ sendId: z.uuid() }), output: noAnswer },
  /** Forgets the response shown in a tab. */
  'responses:release': { input: z.strictObject({ tabId: z.uuid() }), output: noAnswer },
  /** Asks where to save. Returns the file name, or null if the user cancelled. */
  'responses:save': {
    input: z.strictObject({ responseId: z.uuid() }),
    output: z.string().nullable(),
  },

  /** Asks for a file. Pass a file ID to say where an already named file is on this computer. */
  'files:choose': {
    input: z.strictObject({ fileId: z.uuid().optional() }),
    output: fileRefSchema.nullable(),
  },
  /** Which of these files this computer has a location for. */
  'files:known': { input: z.array(z.uuid()), output: z.array(z.uuid()) },

  'history:list': {
    input: z.strictObject({ workspaceId: z.uuid(), search: z.string().max(500) }),
    output: z.array(historyEntrySchema),
  },
  'history:get': { input: byId, output: historyDetailSchema },
  'history:delete': { input: byId, output: noAnswer },
  'history:clear': { input: byWorkspace, output: noAnswer },

  'settings:get': { input: nothing, output: settingsSchema },
  'settings:update': { input: settingsSchema.partial().strict(), output: settingsSchema },
  /** An empty value removes the password. It is never sent back. */
  'settings:setSecret': {
    input: z.strictObject({ secret: settingsSecretSchema, value: z.string().max(10_000) }),
    output: settingsSchema,
  },
} as const;

export type IpcContract = typeof ipcContract;
export type IpcMethod = keyof IpcContract;
export type IpcInput<M extends IpcMethod> = z.input<IpcContract[M]['input']>;
export type IpcOutput<M extends IpcMethod> = z.output<IpcContract[M]['output']>;

export const errorCodeSchema = z.enum(['invalid_input', 'not_found', 'not_allowed', 'internal']);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export type IpcResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };

export const commandSchema = z.enum([
  'new-workspace',
  'new-project',
  'new-tab',
  'close-tab',
  'save',
  'send',
  'palette',
  'open-settings',
  'toggle-console',
  'toggle-layout',
]);
export type Command = z.infer<typeof commandSchema>;

/** Everything main can push to a window. */
export const appEventSchema = z.discriminatedUnion('type', [
  /** All record changes from one transaction, in order. */
  z.object({ type: z.literal('records'), changes: z.array(recordChangeSchema) }),
  z.object({ type: z.literal('settings'), settings: settingsSchema }),
  z.object({ type: z.literal('history'), workspaceId: z.uuid() }),
  z.object({ type: z.literal('command'), command: commandSchema }),
]);
export type AppEvent = z.infer<typeof appEventSchema>;

export const EVENT_CHANNEL = 'app:event';
