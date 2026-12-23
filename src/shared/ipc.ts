import { z } from 'zod';
import { changeOperationSchema, recordNameSchema, workspaceSchema } from './records.ts';
import { settingsSchema } from './settings.ts';

const nothing = z.undefined();
const byId = z.strictObject({ id: z.uuid() });

export const appInfoSchema = z.object({
  version: z.string(),
  platform: z.string(),
  profile: z.string(),
  dataFolder: z.string(),
});
export type AppInfo = z.infer<typeof appInfoSchema>;

/** Every call the renderer can make. Main validates both directions against this. */
export const ipcContract = {
  'app:info': { input: nothing, output: appInfoSchema },
  'workspaces:list': { input: nothing, output: z.array(workspaceSchema) },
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
  'settings:get': { input: nothing, output: settingsSchema },
  'settings:update': { input: settingsSchema.partial().strict(), output: settingsSchema },
} as const;

export type IpcContract = typeof ipcContract;
export type IpcMethod = keyof IpcContract;
export type IpcInput<M extends IpcMethod> = z.input<IpcContract[M]['input']>;
export type IpcOutput<M extends IpcMethod> = z.output<IpcContract[M]['output']>;

export const errorCodeSchema = z.enum(['invalid_input', 'not_found', 'not_allowed', 'internal']);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

export type IpcResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };

export const menuCommandSchema = z.enum(['new-workspace', 'open-settings', 'close-tab']);
export type MenuCommand = z.infer<typeof menuCommandSchema>;

/** Everything main can push to a window. */
export const appEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('record'),
    recordType: z.literal('workspace'),
    operation: changeOperationSchema,
    seq: z.number().int(),
    record: workspaceSchema,
  }),
  z.object({ type: z.literal('settings'), settings: settingsSchema }),
  z.object({ type: z.literal('menu'), command: menuCommandSchema }),
]);
export type AppEvent = z.infer<typeof appEventSchema>;
export type RecordEvent = Extract<AppEvent, { type: 'record' }>;

export const EVENT_CHANNEL = 'app:event';
