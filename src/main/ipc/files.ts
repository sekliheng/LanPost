import { randomUUID } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { app, BrowserWindow, dialog } from 'electron';
import { headerValue } from '../../shared/headers.ts';
import type { FileRef } from '../../shared/requests.ts';
import type { BodyStore, StoredResponse } from '../http/bodyStore.ts';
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
