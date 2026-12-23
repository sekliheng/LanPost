import { z } from 'zod';
import { BACKUP_FORMAT } from '../app.ts';
import { safeAuth, safeContent } from './clean.ts';
import { emptyConnections } from '../realtime/request.ts';
import { typeOf } from '../requests.ts';
import { asFields, asList, ImportError, type Fields, type Report } from './report.ts';
import {
  projectTreeSchema,
  requestsIn,
  type ProjectTree,
  type Secrets,
  type TreeItem,
} from './tree.ts';

/** Goes up when an older app could not read a new file correctly. */
const VERSION = 2;
/** The first version that knows types of requests other than HTTP. */
const WITH_TYPES = 2;

const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.number().int().min(1).max(VERSION),
  exportedAt: z.string(),
  project: projectTreeSchema,
  /** Passwords and tokens by ID. Null if they were left out. */
  secrets: z.record(z.uuid(), z.string()).nullable(),
});

export const isBackup = (source: Fields): boolean => source['format'] === BACKUP_FORMAT;

export function writeBackup(project: ProjectTree, secrets: Secrets | null, now: Date): string {
  // An older app can read a file that only holds what it knows.
  const isPlain = [...requestsIn(project.items)].every(
    ({ request }) => typeOf(request.content) === 'http',
  );
  const backup: z.infer<typeof backupSchema> = {
    format: BACKUP_FORMAT,
    version: isPlain ? 1 : WITH_TYPES,
    exportedAt: now.toISOString(),
    project,
    secrets: secrets && Object.fromEntries(secrets),
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/** Files from before there were types only hold HTTP requests. */
function withTypes(items: unknown): unknown {
  const content = (value: unknown) => ({
    connection: emptyConnections.http,
    listeners: [],
    messages: [],
    ...asFields(value),
  });
  if (!Array.isArray(items)) return items;
  return items.map((value: unknown) => {
    const item = asFields(value);
    if (item['type'] === 'folder') return { ...item, items: withTypes(item['items']) };
    const examples = asList(item['examples']).map((example) => {
      const fields = asFields(example);
      return { ...fields, request: content(fields['request']) };
    });
    return { ...item, content: content(item['content']), examples };
  });
}

/** Gives every secret and file a new ID, so a file cannot name one that is already here. */
export function readBackup(source: Fields, secrets: Secrets, report: Report): ProjectTree {
  if (typeof source['version'] === 'number' && source['version'] > VERSION) {
    throw new ImportError(
      'This backup was made by a newer version. Update the app, then try again.',
    );
  }
  const upgraded = () => {
    const old = asFields(source['project']);
    return { ...source, project: { ...old, items: withTypes(old['items']) } };
  };
  const parsed = backupSchema.safeParse(source['version'] === 1 ? upgraded() : source);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new ImportError(
      `This backup is damaged or was edited by hand. The problem is at ${issue?.path.join(' > ') || 'the start'}: ${issue?.message ?? 'unknown'}`,
    );
  }
  const { project, secrets: saved } = parsed.data;
  const ids = new Map<string, string>();
  const swap = (id: string) => {
    let next = ids.get(id);
    if (next === undefined) {
      next = crypto.randomUUID();
      ids.set(id, next);
      const value = saved?.[id];
      if (value !== undefined) secrets.set(next, value);
    }
    return next;
  };
  const { variables, environments } = project;
  for (const { key, isSecret, localValue } of [
    ...variables,
    ...environments.flatMap((environment) => environment.variables),
  ]) {
    if (isSecret && localValue === null) {
      report.todo(`Enter the value of the secret variable “${key}”. The backup does not have it.`);
    }
  }
  const items = (list: readonly TreeItem[]): TreeItem[] =>
    list.map((item) =>
      item.type === 'folder'
        ? { ...item, auth: safeAuth(item.auth, swap), items: items(item.items) }
        : {
            ...item,
            content: safeContent(item.content, swap),
            examples: item.examples.map((e) => ({ ...e, request: safeContent(e.request, swap) })),
          },
    );
  const tree = { ...project, auth: safeAuth(project.auth, swap), items: items(project.items) };
  if (JSON.stringify(tree).includes('"fileId":"')) {
    report.todo('Choose the files in requests again. A backup only has their names.');
  }
  if (/"secretId":"/.test(JSON.stringify(tree)) && saved === null) {
    report.todo('Enter passwords and tokens again. The backup does not have them.');
  }
  return tree;
}
