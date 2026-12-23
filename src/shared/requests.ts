import { z } from 'zod';
import { authSchema, emptyAuth } from './auth.ts';
import { fileRefSchema, type FileRef } from './fileRef.ts';
import {
  connectionSchema,
  emptyConnections,
  listenerSchema,
  savedMessageSchema,
  type RequestType,
} from './realtime/request.ts';

export { fileRefSchema, type FileRef };

export const rowSchema = z.object({
  id: z.uuid(),
  enabled: z.boolean(),
  key: z.string(),
  value: z.string(),
  description: z.string(),
});
export type Row = z.infer<typeof rowSchema>;

export const pathVariableSchema = z.object({
  key: z.string(),
  value: z.string(),
  description: z.string(),
});
export type PathVariable = z.infer<typeof pathVariableSchema>;

export const formRowSchema = rowSchema.extend({
  kind: z.enum(['text', 'file']),
  file: fileRefSchema.nullable(),
});
export type FormRow = z.infer<typeof formRowSchema>;

export const rawLanguageSchema = z.enum(['json', 'xml', 'html', 'text', 'javascript']);
export type RawLanguage = z.infer<typeof rawLanguageSchema>;

export const bodySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('form-data'), rows: z.array(formRowSchema) }),
  z.object({ type: z.literal('urlencoded'), rows: z.array(rowSchema) }),
  z.object({ type: z.literal('raw'), language: rawLanguageSchema, text: z.string() }),
  z.object({ type: z.literal('binary'), file: fileRefSchema.nullable() }),
  z.object({ type: z.literal('graphql'), query: z.string(), variables: z.string() }),
]);
export type Body = z.infer<typeof bodySchema>;
export type BodyType = Body['type'];

export const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export const requestSettingsSchema = z.object({
  /** Longest wait without hearing from the server. 0 means no limit. */
  timeoutMs: z.number().int().min(0).max(MAX_TIMEOUT_MS),
  followRedirects: z.boolean(),
  verifyTls: z.boolean(),
});
export type RequestSettings = z.infer<typeof requestSettingsSchema>;

export const defaultRequestSettings: RequestSettings = {
  timeoutMs: 30_000,
  followRedirects: true,
  verifyTls: true,
};

export const methodSchema = z
  .string()
  .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,40}$/, 'The method can only use letters, numbers and "-".');

export const MAX_SCRIPT = 1_000_000;
export const scriptSchema = z
  .string()
  .max(MAX_SCRIPT, 'A script can hold up to 1 million characters.');

/** What is sent, and how. */
export const requestDataSchema = z.object({
  description: z.string(),
  // Not checked here, so a half-typed method can still be kept in a draft.
  method: z.string(),
  url: z.string(),
  params: z.array(rowSchema),
  pathVariables: z.array(pathVariableSchema),
  headers: z.array(rowSchema),
  body: bodySchema,
  auth: authSchema,
  settings: requestSettingsSchema,
  /** Which type of request it is, with the settings only that type has. */
  connection: connectionSchema,
  /** What it listens to, for types that can choose. */
  listeners: z.array(listenerSchema),
  /** Saved messages, for types that send more than one. */
  messages: z.array(savedMessageSchema),
});
export type RequestData = z.infer<typeof requestDataSchema>;

/** Everything about a request that a person edits, except its name and place in the tree. */
export const requestContentSchema = requestDataSchema.extend({
  preRequestScript: scriptSchema,
  testScript: scriptSchema,
});
export type RequestContent = z.infer<typeof requestContentSchema>;

export const requestContentFields = Object.keys(
  requestContentSchema.shape,
) as (keyof RequestContent)[];

export const typeOf = ({ connection }: Pick<RequestData, 'connection'>): RequestType =>
  connection.type;

const badges: Record<Exclude<RequestType, 'http'>, string> = {
  websocket: 'WS',
  socketio: 'IO',
  mqtt: 'MQ',
};

/** The short mark in lists: the method, or the type if it has none. */
export const badgeOf = ({ connection, method }: Pick<RequestData, 'connection' | 'method'>) =>
  connection.type === 'http' ? method : badges[connection.type];

export const emptyRequestData = (type: RequestType = 'http'): RequestData => ({
  description: '',
  method: 'GET',
  url: '',
  params: [],
  pathVariables: [],
  headers: [],
  body: { type: 'none' },
  // The password of a project is for HTTP, and should not go to a broker by accident.
  auth: type === 'mqtt' ? emptyAuth.none : emptyAuth.inherit,
  settings: defaultRequestSettings,
  connection: emptyConnections[type],
  listeners: [],
  messages: [],
});

export const emptyRequest = (type: RequestType = 'http'): RequestContent => ({
  ...emptyRequestData(type),
  preRequestScript: '',
  testScript: '',
});

export const newRow = (key = '', value = ''): Row => ({
  id: crypto.randomUUID(),
  enabled: true,
  key,
  value,
  description: '',
});

export const newFormRow = (key = '', value = ''): FormRow => ({
  ...newRow(key, value),
  kind: 'text',
  file: null,
});

/** The content fields only, dropping record details such as the name and revision. */
export const contentOf = (source: RequestContent): RequestContent =>
  requestContentSchema.parse(source);

/** Fields that differ. Rows and bodies are compared by value. */
export function changedFields(
  before: RequestContent,
  after: RequestContent,
): (keyof RequestContent)[] {
  return requestContentFields.filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}
