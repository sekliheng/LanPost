import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Body, FileRef, FormRow } from '../../shared/requests.ts';
import { InputError } from './errors.ts';

const PREVIEW_LENGTH = 20_000;

const rawTypes = {
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  text: 'text/plain',
  javascript: 'application/javascript',
};

const fileTypes: Record<string, string> = {
  '.csv': 'text/csv',
  '.gif': 'image/gif',
  '.html': 'text/html',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
};

type Part = Buffer | { path: string; name: string; size: number };

/** A body that can be sent again, for redirects that repeat the request. */
export interface PreparedBody {
  contentType: string | undefined;
  length: number;
  /** For the console. */
  preview: string;
  chunks(): AsyncIterable<Buffer>;
}

export type FindFile = (fileId: string) => string | undefined;

async function filePart(file: FileRef, findFile: FindFile): Promise<Exclude<Part, Buffer>> {
  const path = findFile(file.fileId);
  if (path === undefined) {
    throw new InputError(
      'file',
      `Choose where “${file.fileName}” is on this computer.`,
      'The request names this file, but its location is not known here.',
      ['Open the Body tab and choose the file again.'],
    );
  }
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) {
    throw new InputError(
      'file',
      `“${file.fileName}” could not be read.`,
      'It may have been moved, renamed or deleted since it was chosen.',
      ['Open the Body tab and choose the file again.'],
    );
  }
  return { path, name: file.fileName, size: info.size };
}

/** Escapes names the way browsers do, so quotes and line breaks cannot end the header. */
const escapeName = (name: string) => name.replace(/\r\n|\r|\n/g, '%0D%0A').replace(/"/g, '%22');

async function multipart(rows: readonly FormRow[], boundary: string, findFile: FindFile) {
  const parts: Part[] = [];
  for (const row of rows.filter((r) => r.enabled && r.key !== '')) {
    let disposition = `form-data; name="${escapeName(row.key)}"`;
    let type = '';
    let content: Part = Buffer.from(row.value);
    if (row.kind === 'file') {
      if (!row.file) {
        throw new InputError('file', `Choose a file for “${row.key}”.`, 'No file is selected.', [
          'Choose a file in the Body tab, or turn that row off.',
        ]);
      }
      content = await filePart(row.file, findFile);
      disposition += `; filename="${escapeName(content.name)}"`;
      type = `Content-Type: ${typeOfFile(content.name)}\r\n`;
    }
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: ${disposition}\r\n${type}\r\n`),
      content,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return parts;
}

const typeOfFile = (name: string) =>
  fileTypes[extname(name).toLowerCase()] ?? 'application/octet-stream';

export async function prepareBody(
  body: Body,
  findFile: FindFile,
): Promise<PreparedBody | undefined> {
  switch (body.type) {
    case 'none':
      return undefined;
    case 'raw':
      return prepared([Buffer.from(body.text)], rawTypes[body.language]);
    case 'urlencoded': {
      const rows = body.rows.filter((row) => row.enabled && row.key !== '');
      const text = new URLSearchParams(
        rows.map((row): [string, string] => [row.key, row.value]),
      ).toString();
      return prepared([Buffer.from(text)], 'application/x-www-form-urlencoded');
    }
    case 'graphql': {
      let variables: unknown;
      try {
        variables = body.variables.trim() === '' ? undefined : JSON.parse(body.variables);
      } catch (error) {
        throw new InputError(
          'input',
          'The GraphQL variables are not valid JSON.',
          (error as Error).message,
          ['Correct the variables in the Body tab.'],
        );
      }
      const text = JSON.stringify({ query: body.query, variables });
      return prepared([Buffer.from(text)], 'application/json');
    }
    case 'form-data': {
      const boundary = `----FormBoundary${randomUUID().replaceAll('-', '')}`;
      const parts = await multipart(body.rows, boundary, findFile);
      return prepared(parts, `multipart/form-data; boundary=${boundary}`);
    }
    case 'binary': {
      if (!body.file) {
        throw new InputError('file', 'Choose a file to send.', 'No file is selected.', [
          'Choose a file in the Body tab, or set the body to None.',
        ]);
      }
      return prepared([await filePart(body.file, findFile)], typeOfFile(body.file.fileName));
    }
  }
}

function prepared(parts: readonly Part[], contentType: string): PreparedBody {
  const text = parts
    .map((part) =>
      Buffer.isBuffer(part)
        ? part.subarray(0, PREVIEW_LENGTH).toString()
        : `(contents of ${part.name}, ${part.size} bytes)`,
    )
    .join('');
  return {
    contentType,
    length: parts.reduce((sum, p) => sum + (Buffer.isBuffer(p) ? p.length : p.size), 0),
    preview:
      text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH)}\n… (cut short)` : text,
    async *chunks() {
      for (const part of parts) {
        if (Buffer.isBuffer(part)) {
          if (part.length > 0) yield part;
        } else if (part.size > 0) {
          // Stop at the size already announced, in case the file is still growing.
          yield* createReadStream(part.path, { end: part.size - 1 }) as AsyncIterable<Buffer>;
        }
      }
    },
  };
}
