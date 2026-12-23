import { z } from 'zod';
import { authSchema, emptyAuth } from './auth.ts';

/** Points to a file on this computer. The path itself stays in main, in local_values. */
export const fileRefSchema = z.object({ fileId: z.uuid(), fileName: z.string() });
export type FileRef = z.infer<typeof fileRefSchema>;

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

export const emptyRequestData = (): RequestData => ({
  description: '',
  method: 'GET',
  url: '',
  params: [],
  pathVariables: [],
  headers: [],
  body: { type: 'none' },
  auth: emptyAuth.inherit,
  settings: defaultRequestSettings,
});

export const emptyRequest = (): RequestContent => ({
  ...emptyRequestData(),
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
