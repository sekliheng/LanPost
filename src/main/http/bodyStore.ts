import { randomUUID } from 'node:crypto';
import { createWriteStream, mkdirSync, rmSync, type WriteStream } from 'node:fs';
import { copyFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { MAX_SHOWN_BODY, PARTIAL_BODY } from '../../shared/http.ts';
import type { HeaderList } from '../../shared/records.ts';

export interface StoredBody {
  size: number;
  /** The whole body, or its start when it is in a file. */
  shown: Buffer;
  /** Set when the body was too large to keep in memory. */
  path: string | undefined;
}

export interface StoredResponse {
  id: string;
  url: string;
  status: number;
  statusText: string;
  headers: HeaderList;
  body: StoredBody;
}

/** Keeps the latest response of each tab. Large bodies are in temporary files. */
export class BodyStore {
  readonly #folder: string;
  readonly #byTab = new Map<string, StoredResponse>();

  constructor(folder: string) {
    this.#folder = folder;
    this.clear();
  }

  /** Also removes files left behind by a crash. */
  clear(): void {
    this.#byTab.clear();
    rmSync(this.#folder, { recursive: true, force: true });
    mkdirSync(this.#folder, { recursive: true });
  }

  newWriter(): BodyWriter {
    return new BodyWriter(join(this.#folder, randomUUID()));
  }

  put(tabId: string, response: StoredResponse): void {
    this.release(tabId);
    this.#byTab.set(tabId, response);
  }

  get(responseId: string): StoredResponse | undefined {
    return [...this.#byTab.values()].find((response) => response.id === responseId);
  }

  release(tabId: string): void {
    const path = this.#byTab.get(tabId)?.body.path;
    this.#byTab.delete(tabId);
    if (path) void removeQuietly(path);
  }

  /** For a response that is not kept. */
  discard(body: StoredBody): void {
    if (body.path) void removeQuietly(body.path);
  }

  async saveTo(response: StoredResponse, target: string): Promise<void> {
    if (response.body.path) await copyFile(response.body.path, target);
    else await writeFile(target, response.body.shown);
  }
}

/** A failed clean-up is harmless: the folder is emptied when the app starts. */
const removeQuietly = (path: string) => rm(path, { force: true }).catch(() => undefined);

/** Collects a body in memory, and moves to a file once it grows too large. */
export class BodyWriter {
  readonly #path: string;
  #chunks: Buffer[] = [];
  #size = 0;
  #file: WriteStream | undefined;
  #fileError: Error | undefined;

  constructor(path: string) {
    this.#path = path;
  }

  async write(chunk: Buffer): Promise<void> {
    this.#size += chunk.length;
    if (!this.#file) {
      this.#chunks.push(chunk);
      if (this.#size <= MAX_SHOWN_BODY) return;
      this.#file = createWriteStream(this.#path);
      this.#file.on('error', (error) => (this.#fileError = error));
      const all = Buffer.concat(this.#chunks);
      this.#chunks = [Buffer.from(all.subarray(0, PARTIAL_BODY))];
      chunk = all;
    }
    if (this.#fileError) throw this.#fileError;
    // Waiting here slows the download down to the speed of the disk.
    if (!this.#file.write(chunk)) await once(this.#file, 'drain');
  }

  async finish(): Promise<StoredBody> {
    if (this.#file) {
      this.#file.end();
      await finished(this.#file);
    }
    return {
      size: this.#size,
      shown: Buffer.concat(this.#chunks),
      path: this.#file && this.#path,
    };
  }

  async discard(): Promise<void> {
    if (!this.#file) return;
    this.#file.destroy();
    await finished(this.#file).catch(() => undefined);
    await removeQuietly(this.#path);
  }
}
