import { formatJson, formatXml, isJson } from '../../../shared/format.ts';
import { headerValue } from '../../../shared/headers.ts';
import type { HeaderList } from '../../../shared/records.ts';

export type BodyKind = 'json' | 'xml' | 'html' | 'javascript' | 'css' | 'text' | 'image' | 'binary';

export interface ReadableBody {
  kind: BodyKind;
  mimeType: string;
  /** Empty for images and binary data. */
  text: string;
}

function kindOfType(type: string): BodyKind | undefined {
  if (type.startsWith('image/')) return 'image';
  if (/[/+]json$|\/x-ndjson$/.test(type)) return 'json';
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html';
  if (/[/+]xml$/.test(type)) return 'xml';
  if (/javascript$|ecmascript$/.test(type)) return 'javascript';
  if (type === 'text/css') return 'css';
  if (type.startsWith('text/')) return 'text';
  if (/^(audio|video|font)\/|\/(pdf|zip|gzip|x-tar|wasm)$/.test(type)) return 'binary';
  return undefined;
}

function decode(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // The server named a character set that does not exist.
    return new TextDecoder().decode(bytes);
  }
}

/** Works out what a body is, from its type and then from its content. */
export function readBody(bytes: Uint8Array, headers: HeaderList): ReadableBody {
  const contentType = headerValue(headers, 'content-type') ?? '';
  const mimeType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  const charset = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  const known = kindOfType(mimeType);
  if (known === 'image' || known === 'binary') return { kind: known, mimeType, text: '' };
  if (known === undefined && bytes.subarray(0, 4000).includes(0)) {
    return { kind: 'binary', mimeType, text: '' };
  }
  const text = decode(bytes, charset);
  if (known !== undefined && known !== 'text') return { kind: known, mimeType, text };
  // Many servers send JSON as plain text or without a type.
  const isProbablyJson = /^\s*[{[]/.test(text) && isJson(text);
  return { kind: isProbablyJson ? 'json' : 'text', mimeType, text };
}

export function prettify({ kind, text }: ReadableBody): string {
  if (kind === 'json') return formatJson(text);
  if (kind === 'xml') return formatXml(text);
  return text;
}
