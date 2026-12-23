import { randomUUID } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { DataFileError, readDataFile } from '../../shared/dataFile.ts';
import { headerValue } from '../../shared/headers.ts';
import type { FileRef } from '../../shared/requests.ts';
import type { DataPreview, RunExport } from '../../shared/runner.ts';
import type { RunnerService } from '../http/runner.ts';
import type { BodyStore, StoredResponse } from '../http/bodyStore.ts';
import type { ConnectionManager } from '../realtime/manager.ts';
import { AppError } from '../services/errors.ts';
import type { LocalValues } from '../services/localValues.ts';

const parentWindow = () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];

/** Asks for a file and remembers where it is. The UI only learns its name. */
export async function chooseFile(
  local: LocalValues,
  fileId: string = randomUUID(),
): Promise<FileRef | null> {
  const window = parentWindow();
  if (!window) return null;
  const { filePaths } = await dialog.showOpenDialog(window, {
    properties: ['openFile', 'showHiddenFiles'],
  });
  const path = filePaths[0];
  if (path === undefined) return null;
  local.setFilePath(fileId, path);
  return { fileId, fileName: basename(path) };
}

export async function saveResponse(bodies: BodyStore, responseId: string): Promise<string | null> {
  const window = parentWindow();
  const response = bodies.get(responseId);
  if (!response) throw new AppError('not_found', 'This response is gone. Send the request again.');
  if (!window) return null;
  const { filePath } = await dialog.showSaveDialog(window, {
    defaultPath: join(app.getPath('downloads'), suggestedName(response)),
  });
  if (!filePath) return null;
  try {
    await bodies.saveTo(response, filePath);
  } catch (error) {
    throw new AppError('not_allowed', `The file was not saved. ${(error as Error).message}`);
  }
  return basename(filePath);
}

const MAX_DATA_FILE = 50_000_000;

/** Asks for a CSV or JSON file with rows for the runner. */
export async function chooseData(runner: RunnerService): Promise<DataPreview | null> {
  const window = parentWindow();
  if (!window) return null;
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: 'Data file',
    properties: ['openFile'],
    filters: [
      { name: 'CSV or JSON', extensions: ['csv', 'tsv', 'txt', 'json'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  const path = filePaths[0];
  if (path === undefined) return null;
  const fileName = basename(path);
  try {
    if ((await stat(path)).size > MAX_DATA_FILE) {
      throw new DataFileError('It is larger than 50 MB, which is the limit.');
    }
    const text = await readFile(path, 'utf8');
    return runner.addData(fileName, readDataFile(text, /\.json$/i.test(fileName)));
  } catch (error) {
    throw new AppError(
      'invalid_input',
      `“${fileName}” cannot be used. ${error instanceof Error ? error.message : ''}`.trim(),
    );
  }
}

export async function saveResults(
  runner: RunnerService,
  runId: string,
  format: RunExport,
): Promise<string | null> {
  const window = parentWindow();
  const { name, text } = runner.write(runId, format);
  if (!window) return null;
  const { filePath } = await dialog.showSaveDialog(window, {
    title: 'Export results',
    defaultPath: join(app.getPath('downloads'), `${safeName(name) || 'Run'} results.${format}`),
  });
  if (!filePath) return null;
  try {
    // Without the mark at the start, Excel shows accents in a CSV file wrongly.
    await writeFile(filePath, format === 'csv' ? `\uFEFF${text}` : text);
  } catch (error) {
    throw new AppError('not_allowed', `The file was not saved. ${(error as Error).message}`);
  }
  return basename(filePath);
}

/** Asks where to save, and saves there. Returns the file name, or null if the user cancelled. */
async function saveWith(name: string, save: (path: string) => Promise<void>) {
  const window = parentWindow();
  if (!window) return null;
  const { filePath } = await dialog.showSaveDialog(window, {
    defaultPath: join(app.getPath('downloads'), name),
  });
  if (!filePath) return null;
  try {
    await save(filePath);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('not_allowed', `The file was not saved. ${(error as Error).message}`);
  }
  return basename(filePath);
}

export async function saveMessage(
  connections: ConnectionManager,
  tabId: string,
  seq: number,
): Promise<string | null> {
  const name = connections.nameFor(tabId, seq);
  if (name === undefined) {
    throw new AppError('not_found', 'This message is no longer in the log.');
  }
  return saveWith(name, (path) => connections.saveMessage(tabId, seq, path));
}

export const exportMessages = (connections: ConnectionManager, tabId: string) =>
  saveWith('messages.json', (path) => connections.exportLog(tabId, path));

const extensions: Record<string, string> = {
  'application/json': '.json',
  'application/pdf': '.pdf',
  'application/xml': '.xml',
  'application/zip': '.zip',
  'image/gif': '.gif',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/svg+xml': '.svg',
  'image/webp': '.webp',
  'text/csv': '.csv',
  'text/html': '.html',
  'text/plain': '.txt',
  'text/xml': '.xml',
};

/** The server's name for the file if it gave one, else the end of the URL. */
export function suggestedName({ url, headers }: Pick<StoredResponse, 'url' | 'headers'>): string {
  const disposition = headerValue(headers, 'content-disposition') ?? '';
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition);
  const fromUrl = new URL(url).pathname.split('/').at(-1);
  const name = safeName(decode(encoded) ?? plain?.[1] ?? plain?.[2] ?? decode(fromUrl) ?? '');
  const type = (headerValue(headers, 'content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  const wanted = name === '' ? 'response' : name;
  return extname(wanted) ? wanted : wanted + (extensions[type ?? ''] ?? '');
}

function decode(text: string | undefined): string | undefined {
  try {
    return text === undefined ? undefined : decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The server chooses this text, so it must not be able to point to another folder. */
const safeName = (name: string) =>
  [...name]
    .map((c) => (c < ' ' || '<>:"/\\|?*'.includes(c) ? '_' : c))
    .join('')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 150);
