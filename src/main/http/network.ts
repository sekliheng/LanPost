import { readFile } from 'node:fs/promises';
import tls from 'node:tls';
import type { ClientCertificate } from '../../shared/settings.ts';
import type { LocalValues } from '../services/localValues.ts';
import type { SettingsService } from '../services/settings.ts';
import { bareHost, portOf, type Proxy, type TlsFiles } from './connect.ts';
import type { Network } from './engine.ts';
import { InputError } from './errors.ts';

/** Asks the operating system. Returns text such as "PROXY host:8080; DIRECT". */
export type FindSystemProxy = (url: string) => Promise<string>;

/** Reads the global network settings each time, so changes apply to the next request. */
export function createNetwork(
  settings: SettingsService,
  local: LocalValues,
  findSystemProxy: FindSystemProxy,
  userAgent: string,
): Network {
  let trusted: { key: string; list: readonly string[] } | undefined;

  const readSettingsFile = async (fileId: string, fileName: string) => {
    const path = local.getFilePath(fileId);
    const content = path && (await readFile(path).catch(() => undefined));
    if (content) return content;
    throw new InputError(
      'file',
      `The certificate file “${fileName}” could not be read.`,
      'It may have been moved, renamed or deleted.',
      ['Choose it again in Settings, or remove it there.'],
    );
  };

  return {
    userAgent,

    async proxyFor(url) {
      const { proxy } = settings.get();
      if (proxy.mode === 'none') return undefined;
      if (proxy.mode === 'system') return parseSystemProxy(await findSystemProxy(url.href));
      if (proxy.host.trim() === '' || isBypassed(url, proxy.bypass)) return undefined;
      const password = (await settings.getSecret({ kind: 'proxy' })) ?? '';
      return {
        host: proxy.host.trim(),
        port: proxy.port,
        credentials: proxy.username === '' ? undefined : `${proxy.username}:${password}`,
      };
    },

    async trustedCertificates() {
      const files = settings.get().caCertificates;
      const extra = await Promise.all(files.map((f) => readSettingsFile(f.fileId, f.fileName)));
      const key = extra.map(String).join('\n');
      if (trusted?.key !== key) {
        const list = [
          ...tls.getCACertificates('default'),
          ...tls.getCACertificates('system'),
          ...extra.map(String),
        ];
        trusted = { key, list: [...new Set(list)] };
      }
      return trusted.list;
    },

    async clientCertificateFor(url): Promise<TlsFiles | undefined> {
      const found = settings.get().clientCertificates.find((c) => matchesHost(url, c.host));
      if (!found) return undefined;
      const read = async (part: 'certificate' | 'key') => {
        const file = found[part];
        if (file) return readSettingsFile(file.fileId, file.fileName);
        throw missingFile(found, part);
      };
      const passphrase = await settings.getSecret({ kind: 'certificate', id: found.id });
      return found.format === 'pfx'
        ? { pfx: await read('certificate'), passphrase }
        : { cert: await read('certificate'), key: await read('key'), passphrase };
    },
  };
}

const missingFile = ({ host }: ClientCertificate, part: 'certificate' | 'key') =>
  new InputError('file', `The client certificate for ${host} has no ${part} file.`, '', [
    'Choose it in Settings, or remove that client certificate.',
  ]);

export function parseSystemProxy(answer: string): Proxy | undefined {
  // The first entry is the one the system prefers.
  const [kind = 'DIRECT', address = ''] = (answer.split(';')[0] ?? '').trim().split(/\s+/);
  if (kind.toUpperCase() === 'DIRECT') return undefined;
  if (kind.toUpperCase() !== 'PROXY') {
    throw new InputError(
      'network',
      `Your system uses a proxy type that is not supported (${kind}).`,
      `The system’s setting is ${answer}`,
      ['Set an HTTP proxy, or no proxy, in Settings.'],
    );
  }
  const url = new URL(`http://${address}`);
  return { host: bareHost(url), port: portOf(url), credentials: undefined };
}

/** Matches "example.com", ".example.com", "*.example.com" and "*". */
export function isBypassed(url: URL, list: string): boolean {
  return list
    .split(/[\s,;]+/)
    .filter((entry) => entry !== '')
    .some((entry) => entry === '*' || matchesHost(url, entry.replace(/^\./, '*.')));
}

export function matchesHost(url: URL, pattern: string): boolean {
  const host = bareHost(url).toLowerCase();
  const wanted = pattern.trim().toLowerCase();
  if (wanted === host) return true;
  const [, name = wanted, port] = /^(.*?):(\d+)$/.exec(wanted) ?? [];
  if (port !== undefined && Number(port) !== portOf(url)) return false;
  const bare = name.replace(/^\[|\]$/g, '');
  return bare.startsWith('*.') ? host.endsWith(bare.slice(1)) : bare === host;
}
