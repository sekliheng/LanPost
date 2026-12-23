import { z } from 'zod';
import { authSchema, oauth2Schema, oauthStatusSchema } from './auth.ts';
import { cookieKeySchema, cookieSchema } from './cookies.ts';
import { sendResultSchema } from './http.ts';
import { deviceNameSchema, inviteSchema, lanStateSchema } from './lan.ts';
import { historyDetailSchema, historyEntrySchema } from './history.ts';
import {
  environmentSchema,
  exampleSchema,
  folderSchema,
  librarySchema,
  localVariableSchema,
  projectSchema,
  recordChangeSchema,
  recordNameSchema,
  recordRefSchema,
  requestSchema,
  variableKeySchema,
  variableSchema,
  workspaceSchema,
} from './records.ts';
import { fileRefSchema, requestContentSchema } from './requests.ts';
import { settingsSchema } from './settings.ts';
import { savedTabsSchema } from './tabs.ts';

const nothing = z.undefined();
const noAnswer = z.void();
const byId = z.strictObject({ id: z.uuid() });
const byWorkspace = z.strictObject({ workspaceId: z.uuid() });
const byProject = z.strictObject({ projectId: z.uuid() });
const byPeer = z.strictObject({ peerId: z.uuid() });
const byProjectAndPeer = z.strictObject({ projectId: z.uuid(), peerId: z.uuid() });
const place = { projectId: z.uuid(), folderId: z.uuid().nullable() };

const oauthInput = { auth: oauth2Schema, projectId: z.uuid().nullable() };

export const foundSecretSchema = z.object({
  item: recordRefSchema,
  name: z.string(),
  /** For example: Header “Authorization”. Never the value. */
  places: z.array(z.string()),
});
export type FoundSecret = z.infer<typeof foundSecretSchema>;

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
  /** Projects and folders can set the auth of what is inside them. */
  'auth:update': {
    input: z.strictObject({
      item: z.strictObject({ type: z.enum(['project', 'folder']), id: z.uuid() }),
      auth: authSchema,
    }),
    output: noAnswer,
  },
  /** Encrypts what was typed in a password field, under an ID the caller made. */
  'secrets:set': {
    input: z.strictObject({ secretId: z.uuid(), value: z.string().max(100_000) }),
    output: noAnswer,
  },
  /** Null if this computer does not have it. */
  'secrets:get': {
    input: z.strictObject({ secretId: z.uuid() }),
    output: z.string().nullable(),
  },

  /** Which of these passwords and tokens this computer has. */
  'secrets:known': { input: z.array(z.uuid()).max(100), output: z.array(z.uuid()) },

  'environments:create': {
    input: z.strictObject({ projectId: z.uuid(), name: recordNameSchema }),
    output: environmentSchema,
  },
  'variables:create': {
    input: z.strictObject({
      projectId: z.uuid().nullable(),
      environmentId: z.uuid().nullable(),
      key: variableKeySchema,
      value: variableSchema.shape.value,
      /** Then the value is only kept on this computer, encrypted. */
      isSecret: z.boolean(),
    }),
    output: variableSchema,
  },
  'variables:update': {
    input: z.strictObject({
      id: z.uuid(),
      changes: variableSchema.pick({ key: true, value: true, enabled: true }).partial().strict(),
    }),
    output: variableSchema,
  },
  /** Moves the value into or out of encrypted storage. */
  'variables:setSecret': {
    input: z.strictObject({ id: z.uuid(), isSecret: z.boolean() }),
    output: noAnswer,
  },
  /** Null removes this computer's own value. */
  'variables:setLocal': {
    input: z.strictObject({ id: z.uuid(), value: variableSchema.shape.value.nullable() }),
    output: noAnswer,
  },
  /** For showing or editing a secret on this computer. */
  'variables:reveal': { input: byId, output: z.string().nullable() },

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
      /** For a request that is not saved yet. */
      projectId: z.uuid().nullable(),
      request: requestContentSchema,
    }),
    output: sendResultSchema,
  },
  'http:cancel': { input: z.strictObject({ sendId: z.uuid() }), output: noAnswer },
  'oauth:getToken': {
    input: z.strictObject({ flowId: z.uuid(), verifyTls: z.boolean(), ...oauthInput }),
    output: oauthStatusSchema,
  },
  'oauth:cancel': { input: z.strictObject({ flowId: z.uuid() }), output: noAnswer },
  'oauth:status': { input: z.strictObject(oauthInput), output: oauthStatusSchema },
  'oauth:forget': { input: z.strictObject(oauthInput), output: noAnswer },

  'cookies:list': { input: byWorkspace, output: z.array(cookieSchema) },
  'cookies:save': {
    input: z.strictObject({
      workspaceId: z.uuid(),
      cookie: cookieSchema,
      /** The cookie this one replaces, if its name or place changed. */
      previous: cookieKeySchema.nullable(),
    }),
    output: noAnswer,
  },
  'cookies:delete': {
    input: z.strictObject({ workspaceId: z.uuid(), cookie: cookieKeySchema }),
    output: noAnswer,
  },
  'cookies:clear': { input: byWorkspace, output: noAnswer },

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

  'clipboard:write': {
    input: z.strictObject({ text: z.string().max(10_000) }),
    output: noAnswer,
  },

  'lan:get': { input: nothing, output: lanStateSchema },
  'lan:setName': { input: z.strictObject({ name: deviceNameSchema }), output: noAnswer },
  /** Makes a new key. Everyone has to pair with this device again. */
  'lan:resetIdentity': { input: nothing, output: noAnswer },
  /** Suggests a project to people who ask to join. */
  'lan:offer': { input: byProject, output: noAnswer },
  'lan:invite': { input: byProject, output: inviteSchema },
  'lan:stopSharing': { input: byProject, output: noAnswer },
  'lan:grant': { input: byProjectAndPeer, output: noAnswer },
  'lan:revoke': { input: byProjectAndPeer, output: noAnswer },
  'lan:forgetPeer': { input: byPeer, output: noAnswer },
  /** Null declines. */
  'lan:answer': {
    input: z.strictObject({ requestId: z.uuid(), projectIds: z.array(z.uuid()).nullable() }),
    output: noAnswer,
  },
  /** How it goes on is told by `lan` events. */
  'lan:join': {
    input: z.strictObject({
      workspaceId: z.uuid(),
      target: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('code'), code: z.string().max(1_000) }),
        z.strictObject({ kind: z.literal('address'), address: z.string().max(300) }),
        z.strictObject({ kind: z.literal('nearby'), deviceId: z.uuid() }),
      ]),
    }),
    output: noAnswer,
  },
  'lan:confirmJoin': { input: nothing, output: noAnswer },
  'lan:cancelJoin': { input: nothing, output: noAnswer },
  'lan:reconnect': { input: byPeer, output: noAnswer },
  'lan:leave': { input: byProject, output: noAnswer },
  'lan:viewing': {
    input: z.strictObject({
      item: z.strictObject({ projectId: z.uuid(), id: z.uuid() }).nullable(),
    }),
    output: noAnswer,
  },
  /** Likely secrets in a project that sharing would send. */
  'lan:findSecrets': { input: byProject, output: z.array(foundSecretSchema) },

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
  'open-cookies',
  'open-network',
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
  z.object({ type: z.literal('localVariable'), variable: localVariableSchema }),
  z.object({ type: z.literal('cookies'), workspaceId: z.uuid() }),
  z.object({ type: z.literal('lan'), state: lanStateSchema }),
  z.object({ type: z.literal('notice'), tone: z.enum(['info', 'error']), message: z.string() }),
  z.object({ type: z.literal('command'), command: commandSchema }),
]);
export type AppEvent = z.infer<typeof appEventSchema>;

export const EVENT_CHANNEL = 'app:event';
