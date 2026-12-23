import { LineCounter, parseDocument } from 'yaml';
import { APP_NAME } from '../app.ts';
import { isBackup, readBackup } from './backup.ts';
import { isOpenApi, readOpenApi } from './openapi.ts';
import {
  isPostmanCollection,
  isPostmanEnvironment,
  readPostmanCollection,
  readPostmanEnvironment,
} from './postmanImport.ts';
import { asFields, ImportError, Report, type ReportEntry } from './report.ts';
import { projectTreeSchema, treeEnvironmentSchema } from './tree.ts';
import type { ProjectTree, Secrets, TreeEnvironment } from './tree.ts';

export type Imported = { report: ReportEntry[]; format: string } & (
  | { kind: 'project'; project: ProjectTree; secrets: Secrets }
  | { kind: 'environment'; environment: TreeEnvironment }
  | { kind: 'globals'; environment: TreeEnvironment }
);

/** Finds out what a file is and reads it. Throws an `ImportError` if that is not possible. */
export function readImport(text: string): Imported {
  const source = asFields(parse(text.replace(/^\uFEFF/, '')));
  const report = new Report();
  const secrets: Secrets = new Map();
  const project = (format: string, tree: ProjectTree): Imported => ({
    kind: 'project',
    format,
    // The file decided what is in it, so it is checked like anything else from outside.
    project: check(projectTreeSchema.safeParse(tree)),
    secrets,
    report: report.entries(),
  });
  if (isBackup(source)) {
    return project(`${APP_NAME} backup`, readBackup(source, secrets, report));
  }
  if (isOpenApi(source)) return project('OpenAPI', readOpenApi(source, report));
  if (isPostmanCollection(source)) {
    return project('Postman collection', readPostmanCollection(source, secrets, report));
  }
  if (isPostmanEnvironment(source)) {
    const { environment, isGlobal } = readPostmanEnvironment(source, report);
    return {
      kind: isGlobal ? 'globals' : 'environment',
      format: isGlobal ? 'Postman global variables' : 'Postman environment',
      environment: check(treeEnvironmentSchema.safeParse(environment)),
      report: report.entries(),
    };
  }
  throw new ImportError(
    `This file is not something ${APP_NAME} can import. Choose a Postman v2.1 collection or environment, an OpenAPI 3 file, or a project backup.`,
  );
}

function check<T>(
  result:
    | { success: true; data: T }
    | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } },
): T {
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  throw new ImportError(
    `Something in this file cannot be used, at ${issue?.path.map(String).join(' > ')}: ${issue?.message}`,
  );
}

function parse(text: string): unknown {
  if (text.trim() === '') throw new ImportError('This file is empty.');
  if (/^\s*[[{]/.test(text)) {
    try {
      return JSON.parse(text);
    } catch (error) {
      // YAML allows braces too, but a file that starts like this is meant to be JSON.
      throw new ImportError(`This file is not valid JSON. ${(error as Error).message}`, {
        cause: error,
      });
    }
  }
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines, logLevel: 'silent' });
  const [problem] = document.errors;
  if (problem) {
    const { line } = lines.linePos(problem.pos[0]);
    throw new ImportError(`This file is not valid JSON or YAML. Line ${line}: ${problem.message}`);
  }
  try {
    return document.toJS({ maxAliasCount: 1_000 });
  } catch (error) {
    throw new ImportError('This file repeats itself too often to be read.', { cause: error });
  }
}
