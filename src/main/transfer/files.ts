import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { app, BrowserWindow, dialog } from 'electron';
import type { IpcInput, IpcOutput } from '../../shared/ipc.ts';
import { writeBackup } from '../../shared/transfer/backup.ts';
import { writeHtmlDocs } from '../../shared/transfer/htmlDocs.ts';
import { writePostman } from '../../shared/transfer/postmanExport.ts';
import type { Imported } from '../../shared/transfer/readImport.ts';
import { Report } from '../../shared/transfer/report.ts';
import { countItems } from '../../shared/transfer/tree.ts';
import { scriptsIn } from '../services/transfer.ts';
import { AppError } from '../services/errors.ts';
import type { Services } from '../services/index.ts';
import type { WorkerAnswer } from './importWorker.ts';
import createWorker from './importWorker.ts?nodeWorker';

const MAX_FILE = 100_000_000;
const MAX_TIME_MS = 120_000;

/** Reads the file outside the main thread, so a large or hostile one cannot freeze the app. */
function readInWorker(text: string): Promise<Imported> {
  const worker: Worker = createWorker({
    workerData: text,
    resourceLimits: { maxOldGenerationSizeMb: 2_048 },
  });
  return new Promise<Imported>((resolve, reject) => {
    const fail = (message: string) => reject(new AppError('invalid_input', message));
    const timer = setTimeout(
      () => fail('Reading this file took too long, so it was stopped.'),
      MAX_TIME_MS,
    );
    worker.on('message', (answer: WorkerAnswer) => {
      if (answer.ok) resolve(answer.imported);
      else fail(answer.message);
    });
    worker.on('error', () => fail('This file is too large or too complex to read.'));
    worker.on('exit', () => {
      clearTimeout(timer);
      fail('Reading this file was interrupted. Try again.');
    });
  }).finally(() => void worker.terminate());
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Chooses, reads and writes the files for import and export. */
export class TransferFiles {
  readonly #services: Services;
  /** What was read and is waiting for the user to confirm. */
  #waiting: { id: string; imported: Imported } | undefined;

  constructor(services: Services) {
    this.#services = services;
  }

  async chooseImport(): Promise<IpcOutput<'import:choose'>> {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!window) return null;
    const { filePaths } = await dialog.showOpenDialog(window, {
      title: 'Import',
      properties: ['openFile'],
      filters: [
        { name: 'JSON or YAML', extensions: ['json', 'yaml', 'yml'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    const path = filePaths[0];
    if (path === undefined) return null;
    const fileName = basename(path);
    let text: string;
    try {
      const { size } = await stat(path);
      if (size > MAX_FILE) {
        throw new AppError('not_allowed', 'This file is larger than 100 MB, which is the limit.');
      }
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError('not_allowed', `“${fileName}” could not be read. ${reasonOf(error)}`);
    }
    const imported = await readInWorker(text);
    const id = randomUUID();
    this.#waiting = { id, imported };
    const { kind, format, report } = imported;
    if (kind !== 'project') {
      const { name, variables } = imported.environment;
      const counts = { ...noCounts, variables: variables.length };
      const hasScripts = false;
      return { importId: id, kind, format, fileName, name, counts, hasScripts, report };
    }
    const { name, items, environments, documents, variables } = imported.project;
    const counts = {
      ...countItems(items),
      environments: environments.length,
      documents: documents.length,
      variables: variables.length,
    };
    const hasScripts = scriptsIn(imported.project).some((script) => script !== '');
    return { importId: id, kind, format, fileName, name, counts, hasScripts, report };
  }

  async confirmImport({
    importId,
    workspaceId,
    projectId,
    isTrusted,
  }: IpcInput<'import:confirm'>): Promise<IpcOutput<'import:confirm'>> {
    const { transfer, localActor } = this.#services;
    const waiting = this.#waiting;
    if (waiting?.id !== importId) {
      throw new AppError('not_found', 'This import is no longer open. Choose the file again.');
    }
    // Taken away first, so that a second click cannot import it twice.
    this.#waiting = undefined;
    const { imported } = waiting;
    try {
      switch (imported.kind) {
        case 'project': {
          const { project, secrets } = imported;
          const item = await transfer.addProject(
            ...([workspaceId, project, secrets, localActor, isTrusted] as const),
          );
          return { item, turnedOff: 0 };
        }
        case 'environment': {
          if (projectId === null) {
            throw new AppError('invalid_input', 'Choose the project this environment goes in.');
          }
          const { environment } = imported;
          const item = await transfer.addEnvironment(projectId, environment, localActor);
          return { item, turnedOff: 0 };
        }
        case 'globals': {
          const { variables } = imported.environment;
          return { item: null, turnedOff: await transfer.addGlobals(variables, localActor) };
        }
      }
    } catch (error) {
      this.#waiting = waiting;
      throw error;
    }
  }

  forgetImport(importId: string): void {
    if (this.#waiting?.id === importId) this.#waiting = undefined;
  }

  async docs(projectId: string): Promise<string> {
    const { tree } = await this.#services.transfer.read(projectId, false);
    return writeHtmlDocs(tree);
  }

  async exportProject({
    projectId,
    format,
    withSecrets,
  }: IpcInput<'export:project'>): Promise<IpcOutput<'export:project'>> {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!window) return null;
    // Docs are made to be passed on, so they never hold secrets.
    const isWhole = withSecrets && format !== 'docs';
    const { tree, secrets } = await this.#services.transfer.read(projectId, isWhole);
    const report = new Report();
    const text = {
      backup: () => writeBackup(tree, isWhole ? secrets : null, new Date()),
      postman: () => writePostman(tree, secrets, report),
      docs: () => writeHtmlDocs(tree),
    }[format]();
    const endings = { backup: '.backup.json', postman: '.postman_collection.json', docs: '.html' };
    const plainName =
      tree.name.replace(/[^\p{L}\p{N} ._-]+/gu, '_').replace(/^\.+/, '') || 'Project';
    const { filePath } = await dialog.showSaveDialog(window, {
      title: 'Export',
      defaultPath: join(app.getPath('downloads'), plainName + endings[format]),
    });
    if (!filePath) return null;
    // Written next to it first, so that a failure cannot leave half a file.
    const temporary = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await writeFile(temporary, text, { mode: isWhole ? 0o600 : 0o644 });
      await rename(temporary, filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new AppError('not_allowed', `The file was not saved. ${reasonOf(error)}`);
    }
    return { fileName: basename(filePath), report: report.entries() };
  }
}

const noCounts = { folders: 0, requests: 0, examples: 0, environments: 0, documents: 0 };
