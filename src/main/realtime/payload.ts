import { readFile, stat } from 'node:fs/promises';
import { MAX_MESSAGE_MB, type Outgoing, type Payload } from '../../shared/realtime/request.ts';
import type { Connection } from '../../shared/realtime/request.ts';
import { topicProblem } from '../../shared/realtime/topics.ts';
import type { Resolver } from '../../shared/resolveRequest.ts';
import { InputError } from '../http/errors.ts';
import { AppError } from '../services/errors.ts';
import type { ReadyMessage } from './adapter.ts';
import { isReservedEvent } from './socketio.ts';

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

type FindFile = (fileId: string) => string | undefined;

/** Fills in a message, and checks that it can be sent. */
export async function readyMessage(
  message: Outgoing,
  connection: Connection,
  resolver: Resolver,
  findFile: FindFile,
): Promise<ReadyMessage> {
  if (message.type === 'websocket') {
    return { type: 'websocket', ...(await encodePayload(message.payload, resolver, findFile)) };
  }
  if (message.type === 'mqtt') {
    const { qos, retain, properties } = message;
    const topic = resolver.text(message.topic).trim();
    const text = (value: string) => resolver.text(value);
    const responseTopic = text(properties.responseTopic).trim();
    const problem = topicProblem(topic);
    if (problem) throw wrong(problem);
    if (responseTopic !== '' && topicProblem(responseTopic)) {
      throw wrong(`The response topic is not right. ${topicProblem(responseTopic)}`);
    }
    // An empty message is normal here. With "retain", it removes the one that the broker keeps.
    const isEmpty = message.payload.format === 'json' && message.payload.text.trim() === '';
    const content = isEmpty
      ? { data: Buffer.alloc(0), isBinary: false }
      : await encodePayload(message.payload, resolver, findFile);
    return {
      ...{ type: 'mqtt', topic, ...content, qos, retain },
      properties: {
        ...{ responseTopic, expirySeconds: properties.expirySeconds },
        contentType: text(properties.contentType),
        correlationData: text(properties.correlationData),
        user: properties.user
          .map(({ key, value }) => ({ key: text(key), value: text(value) }))
          .filter(({ key }) => key !== ''),
      },
    };
  }
  const version = connection.type === 'socketio' ? connection.version : 'v4';
  const event = resolver.text(message.event).trim();
  if (event === '') throw wrong('Enter the name of an event.');
  if (isReservedEvent(event, version)) {
    throw wrong(`Socket.IO uses the event “${event}” itself. Choose another name.`);
  }
  const args: unknown[] = [];
  for (const [index, payload] of message.args.entries()) {
    if (payload.format === 'json' && payload.text.trim() === '') {
      // Nothing was typed at all, so there is nothing to send with the event.
      if (message.args.length === 1) break;
      throw wrong(
        `Argument ${index + 1} is empty. Fill it in, or remove it to send the event without it.`,
      );
    }
    const { data, isBinary } = await encodePayload(payload, resolver, findFile);
    const text = () => data.toString('utf8');
    args.push(
      isBinary ? data : payload.format === 'json' ? (JSON.parse(text()) as unknown) : text(),
    );
  }
  const { enabled, timeoutSeconds } = message.ack;
  return { type: 'socketio', event, args, ackMs: enabled ? timeoutSeconds * 1000 : null };
}

const inJson = (value: string) => JSON.stringify(value).slice(1, -1);

/** Fills in the auth payload. A value inside quotes cannot end them, whatever it holds. */
export const fillAuthPayload = (text: string, resolver: Resolver): string =>
  text.replace(/"(?:[^"\\]|\\.)*"|[^"]+|"/g, (part) =>
    resolver.text(part, part.startsWith('"') ? inJson : undefined),
  );

/** Reads the auth payload, and remembers its texts as secrets. */
export function readAuthPayload(text: string, resolver: Resolver): object | undefined {
  if (text.trim() === '') return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    // The message of the parser would show a part of the payload.
    payload = undefined;
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new InputError('input', 'The auth payload is not a JSON object.', '', [
      'Write it as {"token": "…"} in the Auth tab.',
    ]);
  }
  const remember = (value: unknown): void => {
    // Hiding every short word would make the log unreadable.
    if (typeof value === 'string' && value.length >= 4) resolver.addSecret(value);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(remember);
  };
  remember(payload);
  return payload;
}
