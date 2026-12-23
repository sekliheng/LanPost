import { z } from 'zod';
import { BACKUP_FORMAT } from '../app.ts';
import { safeAuth, safeContent } from './clean.ts';
import { ImportError, type Fields, type Report } from './report.ts';
import { projectTreeSchema, type ProjectTree, type Secrets, type TreeItem } from './tree.ts';

/** Goes up when an older app could not read a new file correctly. */
const VERSION = 1;

const backupSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(VERSION),
  exportedAt: z.string(),
  project: projectTreeSchema,
  /** Passwords and tokens by ID. Null if they were left out. */
  secrets: z.record(z.uuid(), z.string()).nullable(),
});

export const isBackup = (source: Fields): boolean => source['format'] === BACKUP_FORMAT;

export function writeBackup(project: ProjectTree, secrets: Secrets | null, now: Date): string {
  const backup: z.infer<typeof backupSchema> = {
    format: BACKUP_FORMAT,
    version: VERSION,
    exportedAt: now.toISOString(),
    project,
    secrets: secrets && Object.fromEntries(secrets),
  };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

/** Gives every secret and file a new ID, so a file cannot name one that is already here. */
export function readBackup(source: Fields, secrets: Secrets, report: Report): ProjectTree {
  if (typeof source['version'] === 'number' && source['version'] > VERSION) {
    throw new ImportError(
      'This backup was made by a newer version. Update the app, then try again.',
    );
  }
  const parsed = backupSchema.safeParse(source);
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
    report.todo('Choose the files in request bodies again. A backup only has their names.');
  }
  if (/"secretId":"/.test(JSON.stringify(tree)) && saved === null) {
    report.todo('Enter passwords and tokens again. The backup does not have them.');
  }
  return tree;
}
