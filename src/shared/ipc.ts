import { z } from 'zod';
import { activitySchema } from './activity.ts';
import { oauth2Schema, oauthStatusSchema } from './auth.ts';
import { cookieKeySchema, cookieSchema } from './cookies.ts';
import { editSchema } from './edits.ts';
import { sendResultSchema } from './http.ts';
import {
  deviceNameSchema,
  inviteSchema,
  lanStateSchema,
  roleSchema,
  viewingSchema,
} from './lan.ts';
import { historyDetailSchema, historyEntrySchema } from './history.ts';
import {
  librarySchema,
  localVariableSchema,
  projectSchema,
  recordChangeSchema,
  recordNameSchema,
  recordRefSchema,
  scriptVariableSchema,
  variableSchema,
  workspaceSchema,
} from './records.ts';
import {
  fileRefSchema,
  requestContentSchema,
  requestDataSchema,
  scriptSchema,
} from './requests.ts';
import {
  dataPreviewSchema,
  runExportSchema,
  runOptionsSchema,
  runResultSchema,
  runStateSchema,
} from './runner.ts';
import { scriptToApproveSchema } from './scripts.ts';
import {
  connectionSnapshotSchema,
  connectionStatusSchema,
  logEntrySchema,
  messageDetailSchema,
} from './realtime/connection.ts';
import { listenerSchema, outgoingSchema } from './realtime/request.ts';
import { settingsSchema } from './settings.ts';
import { savedTabsSchema } from './tabs.ts';
import { codeTargetSchema } from './transfer/code.ts';
import { reportEntrySchema } from './transfer/report.ts';

const nothing = z.undefined();
const noAnswer = z.void();
const byId = z.strictObject({ id: z.uuid() });
const byWorkspace = z.strictObject({ workspaceId: z.uuid() });
const byRoot = z.strictObject({ rootId: z.uuid() });
const byPeer = z.strictObject({ peerId: z.uuid() });
const withRole = z.strictObject({ rootId: z.uuid(), role: roleSchema });
const byRootAndPeer = z.strictObject({ rootId: z.uuid(), peerId: z.uuid() });

const byTab = z.strictObject({ tabId: z.uuid() });
const byMessage = byTab.extend({ seq: z.number().int() });
const byRun = z.strictObject({ runId: z.uuid() });

const report = z.array(reportEntrySchema);

/** Nothing was sent, because the user has to look at these first. */
const needsApproval = z.object({
  status: z.literal('approval'),
  scripts: z.array(scriptToApproveSchema),
});

const oauthInput = { auth: oauth2Schema, projectId: z.uuid().nullable() };

export const foundSecretSchema = z.object({
  item: recordRefSchema,
  name: z.string(),
  /** For example: Header “Authorization”. Never the value. */
  places: z.array(z.string()),
});
export type FoundSecret = z.infer<typeof foundSecretSchema>;

/** The only kind of address that a document can open. */
export const webLinkSchema = z
  .url({ protocol: /^https?$/ })
  .max(4_000)
  .transform((url) => new URL(url).href);

/** What is in a file that was chosen for import. Nothing is saved yet. */
export const importPreviewSchema = z.object({
  importId: z.uuid(),
  kind: z.enum(['project', 'environment', 'globals']),
  /** Such as "Postman collection". */
  format: z.string(),
  fileName: z.string(),
  name: z.string(),
  counts: z.object({
    folders: z.number(),
    requests: z.number(),
    examples: z.number(),
    environments: z.number(),
    documents: z.number(),
    variables: z.number(),
  }),
  hasScripts: z.boolean(),
  report,
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

export const exportFormatSchema = z.enum(['backup', 'postman', 'docs']);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

export const appInfoSchema = z.object({
  version: z.string(),
  platform: z.string(),
  profile: z.string(),
  dataFolder: z.string(),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

/** A released version, such as 1.2.3. */
export const versionSchema = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/);
export const updateCheckSchema = z.object({ version: versionSchema, isNewer: z.boolean() });
export type UpdateCheck = z.infer<typeof updateCheckSchema>;

/** Which secret in settings a password belongs to. */
export const settingsSecretSchema = z.union([
  z.strictObject({ kind: z.literal('proxy') }),
  z.strictObject({ kind: z.literal('certificate'), id: z.uuid() }),
]);
export type SettingsSecret = z.infer<typeof settingsSecretSchema>;

/** Every call the renderer can make. Main validates both directions against this. */
export const ipcContract = {
  'app:info': { input: nothing, output: appInfoSchema },
  'updates:check': { input: nothing, output: updateCheckSchema },
  'updates:open': { input: z.strictObject({ version: versionSchema }), output: nothing },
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
  /** Any change inside a project, ours or one that others share with us. */
  'library:edit': { input: editSchema, output: z.array(recordRefSchema) },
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

  /** Null removes this computer's own value. */
  'variables:setLocal': {
    input: z.strictObject({ id: z.uuid(), value: variableSchema.shape.value.nullable() }),
    output: noAnswer,
  },
  /** Removes a variable that a script made here. */
  'variables:deleteScripted': {
    input: z.strictObject({ ownerId: z.uuid(), key: z.string().max(200) }),
    output: noAnswer,
  },
  /** For showing or editing a secret on this computer. */
  'variables:reveal': { input: byId, output: z.string().nullable() },

  'examples:create': {
    input: z.strictObject({
      requestId: z.uuid(),
      name: recordNameSchema,
      request: requestDataSchema,
      responseId: z.uuid(),
    }),
    output: z.array(recordRefSchema),
  },
  'examples:body': { input: byId, output: z.instanceof(Uint8Array) },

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
      /** For scripts, and to name it when asking about them. */
      name: z.string().max(200),
      request: requestContentSchema,
    }),
    output: z.discriminatedUnion('status', [
      z.object({ status: z.literal('sent'), result: sendResultSchema }),
      needsApproval,
    ]),
  },
  /** Opens a connection that lasts. How it goes on is told by `connection` events. */
  'connections:open': {
    input: z.strictObject({
      tabId: z.uuid(),
      workspaceId: z.uuid(),
      requestId: z.uuid().nullable(),
      /** For a request that is not saved yet. */
      projectId: z.uuid().nullable(),
      request: requestContentSchema,
    }),
    output: noAnswer,
  },
  'connections:close': {
    input: byTab.extend({
      /** What to tell the server. */
      code: z.number().int().optional(),
      reason: z.string().max(500).optional(),
    }),
    output: noAnswer,
  },
  /** Changes which events an open connection shows. */
  'connections:listen': {
    input: byTab.extend({ allEvents: z.boolean(), listeners: z.array(listenerSchema).max(1_000) }),
    output: noAnswer,
  },
  'connections:send': { input: byTab.extend({ message: outgoingSchema }), output: noAnswer },
  /** Every log there is, for a window that has just opened. */
  'connections:list': { input: nothing, output: z.array(connectionSnapshotSchema) },
  /** Closes the connection and forgets its log. */
  'connections:release': { input: byTab, output: noAnswer },
  'connections:clear': { input: byTab, output: noAnswer },
  /** Messages after `after` that contain a text, by their numbers. */
  'connections:search': {
    input: byTab.extend({ text: z.string().max(1_000), after: z.number().int() }),
    output: z.array(z.number().int()),
  },
  'connections:message': { input: byMessage, output: messageDetailSchema },
  /** Both ask where to save. They return the file name, or null if the user cancelled. */
  'connections:saveMessage': { input: byMessage, output: z.string().nullable() },
  'connections:export': { input: byTab, output: z.string().nullable() },
  'http:cancel': { input: z.strictObject({ sendId: z.uuid() }), output: noAnswer },
  /** Allows exactly these texts to run from now on. */
  'scripts:approve': {
    input: z.strictObject({ sources: z.array(scriptSchema).max(100_000) }),
    output: noAnswer,
  },

  'runner:start': {
    input: z.strictObject({ runId: z.uuid(), options: runOptionsSchema }),
    output: z.discriminatedUnion('status', [
      z.object({ status: z.literal('started'), total: z.number().int() }),
      needsApproval,
    ]),
  },
  'runner:stop': { input: byRun, output: noAnswer },
  /** Stops it, and forgets the results. */
  'runner:release': { input: byRun, output: noAnswer },
  /** Asks for a CSV or JSON file. Null if the user cancelled. */
  'runner:chooseData': { input: nothing, output: dataPreviewSchema.nullable() },
  'runner:forgetData': { input: z.strictObject({ dataId: z.uuid() }), output: noAnswer },
  /** Asks where to save. Returns the file name, or null if the user cancelled. */
  'runner:export': {
    input: byRun.extend({ format: runExportSchema }),
    output: z.string().nullable(),
  },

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
    input: z.strictObject({ text: z.string().max(20_000_000) }),
    output: noAnswer,
  },

  /** Opens a web address in the user's browser. */
  'links:open': { input: z.strictObject({ url: webLinkSchema }), output: noAnswer },

  /** Asks for a file and reads it. Null if the user cancelled. */
  'import:choose': { input: nothing, output: importPreviewSchema.nullable() },
  'import:confirm': {
    input: z.strictObject({
      importId: z.uuid(),
      workspaceId: z.uuid(),
      /** Where an environment goes. */
      projectId: z.uuid().nullable(),
      /** Lets the scripts in the file run without asking. */
      isTrusted: z.boolean(),
    }),
    output: z.object({
      item: recordRefSchema.nullable(),
      /** Global variables that were added turned off, because their name was taken. */
      turnedOff: z.number().int(),
    }),
  },
  'import:forget': { input: z.strictObject({ importId: z.uuid() }), output: noAnswer },
  /** Asks where to save. Null if the user cancelled. */
  'export:project': {
    input: z.strictObject({
      projectId: z.uuid(),
      format: exportFormatSchema,
      withSecrets: z.boolean(),
    }),
    output: z.object({ fileName: z.string(), report }).nullable(),
  },
  /** API docs as one HTML page, without secrets. */
  'docs:get': { input: z.strictObject({ projectId: z.uuid() }), output: z.string() },
  'code:generate': {
    input: z.strictObject({
      requestId: z.uuid().nullable(),
      projectId: z.uuid().nullable(),
      request: requestDataSchema,
      target: codeTargetSchema,
      withSecrets: z.boolean(),
    }),
    output: z.object({ code: z.string(), notes: z.array(z.string()) }),
  },

  'lan:get': { input: nothing, output: lanStateSchema },
  'lan:setName': { input: z.strictObject({ name: deviceNameSchema }), output: noAnswer },
  /** Makes a new key. Everyone has to pair with this device again. */
  'lan:resetIdentity': { input: nothing, output: noAnswer },
  /** Suggests a project or document to people who ask to join. */
  'lan:offer': { input: withRole, output: noAnswer },
  'lan:invite': { input: withRole, output: inviteSchema },
  'lan:stopSharing': { input: byRoot, output: noAnswer },
  /** Also changes the role of someone who has access already. */
  'lan:grant': { input: byRootAndPeer.extend({ role: roleSchema }), output: noAnswer },
  'lan:revoke': { input: byRootAndPeer, output: noAnswer },
  'lan:forgetPeer': { input: byPeer, output: noAnswer },
  /** Null declines. */
  'lan:answer': {
    input: z.strictObject({ requestId: z.uuid(), roots: z.array(withRole).nullable() }),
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
  /** Looks at the firewall again. */
  'lan:checkFirewall': { input: nothing, output: noAnswer },
  'lan:reconnect': { input: byPeer, output: noAnswer },
  'lan:leave': { input: byRoot, output: noAnswer },
  'lan:viewing': {
    input: z.strictObject({ item: viewingSchema.nullable() }),
    output: noAnswer,
  },
  /** Who changed what. Asks the owner if it is not ours. */
  'lan:activity': { input: byRoot, output: activitySchema },
  /** Likely secrets in what sharing would send. */
  'lan:findSecrets': { input: byRoot, output: z.array(foundSecretSchema) },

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

export const errorCodeSchema = z.enum([
  'invalid_input',
  'not_found',
  'not_allowed',
  /** Someone else changed the same field first. */
  'conflict',
  'internal',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export type IpcResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };

export const commandSchema = z.enum([
  'new-workspace',
  'new-project',
  'new-tab',
  'import',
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
  /** All variables that scripts made for one environment or project. */
  z.object({
    type: z.literal('scriptVariables'),
    ownerId: z.uuid(),
    variables: z.array(scriptVariableSchema),
  }),
  /** New results of a run, and how it stands. */
  z.object({
    type: z.literal('run'),
    runId: z.uuid(),
    state: runStateSchema,
    results: z.array(runResultSchema),
  }),
  z.object({ type: z.literal('cookies'), workspaceId: z.uuid() }),
  z.object({
    type: z.literal('connection'),
    tabId: z.uuid(),
    status: connectionStatusSchema,
    /** New ones, and some again that have changed since. */
    added: z.array(logEntrySchema),
    /** Anything older is gone. */
    firstSeq: z.number().int(),
    dropped: z.number().int(),
  }),
  z.object({ type: z.literal('lan'), state: lanStateSchema }),
  z.object({ type: z.literal('notice'), tone: z.enum(['info', 'error']), message: z.string() }),
  z.object({ type: z.literal('command'), command: commandSchema }),
]);
export type AppEvent = z.infer<typeof appEventSchema>;

export const EVENT_CHANNEL = 'app:event';
