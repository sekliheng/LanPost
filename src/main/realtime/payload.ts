import { readFile, stat } from 'node:fs/promises';
import { MAX_MESSAGE_MB, type Payload } from '../../shared/realtime/request.ts';
import type { Resolver } from '../../shared/resolveRequest.ts';
import { AppError } from '../services/errors.ts';

/** Turns what the user wrote into bytes, with variables filled in. */
export async function encodePayload(
  payload: Payload,
  resolver: Resolver,
  findFile: (fileId: string) => string | undefined,
): Promise<{ data: Buffer; isBinary: boolean }> {
  if (payload.format === 'file') {
    return { data: await readMessageFile(payload.file, findFile), isBinary: true };
  }
  // As in HTTP bodies, "{{…}}" with an unknown name can be meant for the server.
  const text = resolver.body(payload.text);
  switch (payload.format) {
    case 'text':
      return { data: Buffer.from(text), isBinary: false };
    case 'json':
      try {
        JSON.parse(text);
      } catch (error) {
        throw wrong(
          `This is not valid JSON: ${(error as Error).message}. Correct it, or choose Text to send it as it is.`,
        );
      }
      return { data: Buffer.from(text), isBinary: false };
    case 'base64': {
      const bare = text.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(bare) || bare.replace(/=+$/, '').length % 4 === 1) {
        throw wrong('This is not valid Base64.');
      }
      return { data: Buffer.from(bare, 'base64'), isBinary: true };
    }
    case 'hex': {
      const bare = text.replace(/\s+|0x/gi, '');
      if (!/^(?:[0-9a-f]{2})*$/i.test(bare)) {
        throw wrong('This is not valid hex. Write each byte as two digits, such as “0a ff”.');
      }
      return { data: Buffer.from(bare, 'hex'), isBinary: true };
    }
  }
}

const wrong = (message: string) => new AppError('invalid_input', message);

async function readMessageFile(
  file: { fileId: string; fileName: string } | null,
  findFile: (fileId: string) => string | undefined,
): Promise<Buffer> {
  if (!file) throw wrong('Choose a file to send.');
  const path = findFile(file.fileId);
  try {
    if (path !== undefined) {
      if ((await stat(path)).size <= MAX_MESSAGE_MB * 1_000_000) return await readFile(path);
      throw wrong(`“${file.fileName}” is larger than ${MAX_MESSAGE_MB} MB, which is the limit.`);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
  }
  throw new AppError(
    'not_found',
    `The file “${file.fileName}” was not found on this computer. Choose it again.`,
  );
}
