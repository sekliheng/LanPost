import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../services/errors.ts';

export interface InviteContent {
  /** IPv4 addresses of the host. */
  addresses: string[];
  port: number;
  fingerprint: string;
  token: string;
}

const PREFIX = 'LP1-';
const TOKEN_BYTES = 16;
const HEAD_BYTES = 2 + 32 + TOKEN_BYTES;
const CHECK_BYTES = 3;
const MAX_ADDRESSES = 8;

export const newToken = () => randomBytes(TOKEN_BYTES).toString('base64url');

const checksum = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest().subarray(0, CHECK_BYTES);

/** Packs port, fingerprint, token and addresses. The checksum catches bad copies. */
export function encodeInvite({ addresses, port, fingerprint, token }: InviteContent): string {
  const head = Buffer.alloc(2);
  head.writeUInt16BE(port);
  const bytes = Buffer.concat([
    head,
    Buffer.from(fingerprint, 'hex'),
    Buffer.from(token, 'base64url'),
    ...addresses.slice(0, MAX_ADDRESSES).map((ip) => Buffer.from(ip.split('.').map(Number))),
  ]);
  return PREFIX + Buffer.concat([bytes, checksum(bytes)]).toString('base64url');
}

export function decodeInvite(code: string): InviteContent {
  // Chat apps can add spaces and line breaks.
  const text = code.replace(/\s/g, '');
  if (!text.startsWith(PREFIX)) {
    throw new AppError(
      'invalid_input',
      `This is not an invite code. Codes start with “${PREFIX}”.`,
    );
  }
  const all = Buffer.from(text.slice(PREFIX.length), 'base64url');
  const bytes = all.subarray(0, -CHECK_BYTES);
  const ips = bytes.length - HEAD_BYTES;
  const isValid =
    ips >= 4 &&
    ips % 4 === 0 &&
    ips <= MAX_ADDRESSES * 4 &&
    checksum(bytes).equals(all.subarray(-CHECK_BYTES));
  if (!isValid) {
    throw new AppError('invalid_input', 'This invite code is incomplete. Copy all of it again.');
  }
  const addresses: string[] = [];
  for (let at = HEAD_BYTES; at < bytes.length; at += 4) {
    addresses.push([...bytes.subarray(at, at + 4)].join('.'));
  }
  return {
    port: bytes.readUInt16BE(0),
    fingerprint: bytes.subarray(2, 34).toString('hex'),
    token: bytes.subarray(34, HEAD_BYTES).toString('base64url'),
    addresses,
  };
}
