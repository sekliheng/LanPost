import { z } from 'zod';
import { authSchema, isOnlyReferences, type SecretText } from '../auth.ts';
import {
  documentContentSchema,
  headerListSchema,
  recordNameSchema,
  variableKeySchema,
  variableSchema,
} from '../records.ts';
import { requestDataSchema, scriptSchema } from '../requests.ts';

/**
 * A project outside the database. Every import makes one, and every export is made from one.
 * Values of secrets are never in the tree itself, but in `Secrets`, so they can only end up in
 * encrypted storage or in an export that asks for them.
 */

/** Passwords and tokens by their `secretId`. */
export type Secrets = Map<string, string>;

export const scriptsSchema = z.object({ preRequest: scriptSchema, test: scriptSchema });
export type Scripts = z.infer<typeof scriptsSchema>;
export const noScripts: Scripts = { preRequest: '', test: '' };

export const treeVariableSchema = z.object({
  key: variableKeySchema,
  /** Empty for a secret. */
  value: variableSchema.shape.value,
  isSecret: z.boolean(),
  enabled: z.boolean(),
  /** What only this computer uses, or the value of a secret. Null if not known or left out. */
  localValue: variableSchema.shape.value.nullable(),
});
export type TreeVariable = z.infer<typeof treeVariableSchema>;

export const treeExampleSchema = z.object({
  name: recordNameSchema,
  request: requestDataSchema,
  status: z.number().int(),
  statusText: z.string(),
  headers: headerListSchema,
  /** Base64, because it can be of any kind. */
  body: z.string(),
});
export type TreeExample = z.infer<typeof treeExampleSchema>;

export const treeRequestSchema = z.object({
  type: z.literal('request'),
  /** Only for links from documents. The project it is put in makes its own. */
  id: z.uuid(),
  name: recordNameSchema,
  content: requestDataSchema,
  scripts: scriptsSchema,
  examples: z.array(treeExampleSchema),
});
export type TreeRequest = z.infer<typeof treeRequestSchema>;

export interface TreeFolder {
  type: 'folder';
  name: string;
  description: string;
  auth: z.infer<typeof authSchema>;
  scripts: Scripts;
  items: TreeItem[];
}
export type TreeItem = TreeFolder | TreeRequest;

export const treeFolderSchema: z.ZodType<TreeFolder> = z.object({
  type: z.literal('folder'),
  name: recordNameSchema,
  description: z.string(),
  auth: authSchema,
  scripts: scriptsSchema,
  get items() {
    return z.array(z.union([treeRequestSchema, treeFolderSchema]));
  },
});

export const treeEnvironmentSchema = z.object({
  name: recordNameSchema,
  variables: z.array(treeVariableSchema),
});
export type TreeEnvironment = z.infer<typeof treeEnvironmentSchema>;

export const projectTreeSchema = z.object({
  name: recordNameSchema,
  description: z.string(),
  auth: authSchema,
  scripts: scriptsSchema,
  variables: z.array(treeVariableSchema),
  environments: z.array(treeEnvironmentSchema),
  items: z.array(z.union([treeRequestSchema, treeFolderSchema])),
  documents: z.array(z.object({ name: recordNameSchema, content: documentContentSchema })),
});
export type ProjectTree = z.infer<typeof projectTreeSchema>;

export const newVariable = (key: string, value = '', isSecret = false): TreeVariable => ({
  key,
  value: isSecret ? '' : value,
  isSecret,
  enabled: true,
  localValue: isSecret && value !== '' ? value : null,
});

/** Keeps a typed password out of the tree. A reference to a variable is not a secret itself. */
export function secretText(value: string, secrets: Secrets): SecretText {
  if (value === '' || isOnlyReferences(value)) return { text: value, secretId: null };
  const secretId = crypto.randomUUID();
  secrets.set(secretId, value);
  return { text: '', secretId };
}

/** The other way around. Undefined if the value is not known, or left out on purpose. */
export const plainSecret = (
  { text, secretId }: SecretText,
  secrets: Secrets,
): string | undefined => (secretId === null ? text : secrets.get(secretId));

/** A name that can be saved, whatever the file says. */
export const safeName = (name: unknown, fallback: string): string => {
  const text = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  return text === '' ? fallback : [...text].slice(0, 100).join('').trim();
};

/** The name of a file, even if the text is a whole path. */
export const fileNameOf = (path: string): string => path.split(/[\\/]/).at(-1) ?? '';

export function* requestsIn(
  items: readonly TreeItem[],
  path: readonly string[] = [],
): Generator<{ request: TreeRequest; path: readonly string[] }> {
  for (const item of items) {
    if (item.type === 'request') yield { request: item, path };
    else yield* requestsIn(item.items, [...path, item.name]);
  }
}

export function countItems(items: readonly TreeItem[]) {
  const counts = { folders: 0, requests: 0, examples: 0 };
  for (const item of items) {
    if (item.type === 'request') {
      counts.requests++;
      counts.examples += item.examples.length;
    } else {
      const inside = countItems(item.items);
      counts.folders += inside.folders + 1;
      counts.requests += inside.requests;
      counts.examples += inside.examples;
    }
  }
  return counts;
}
