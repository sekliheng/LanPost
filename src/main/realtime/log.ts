import {
  MAX_SHOWN_MESSAGE,
  PREVIEW_LENGTH,
  type LogEntry,
  type LogKind,
  type MessageDetail,
} from '../../shared/realtime/connection.ts';

/** Whatever the number of messages, so that large ones cannot fill the memory. */
export const MAX_LOG_BYTES = 200_000_000;
/** After this much text, a search lets the app do other work. */
const SEARCH_STEP = 4_000_000;

/** What an entry can have besides its content. */
export type Marks = Partial<Pick<LogEntry, 'event' | 'tags' | 'replyTo' | 'facts' | 'color'>>;

const unmarked = { event: null, tags: [], replyTo: null, facts: [], color: null };

interface Stored {
  entry: LogEntry;
  /** The message, or what there is to say about a system event. */
  data: Buffer;
}

function previewOf(data: Buffer, isBinary: boolean): string {
  if (isBinary) {
    const start = data.subarray(0, 32).toString('hex').replace(/../g, '$& ').trimEnd();
    return data.length > 32 ? `${start} …` : start;
  }
  // A character takes up to 4 bytes.
  const start = data.subarray(0, PREVIEW_LENGTH * 4).toString('utf8');
  return start.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH);
}

/** The newest messages of one tab. Only in memory, and never shared. */
export class MessageLog {
  readonly #stored: Stored[] = [];
  readonly #maxBytes: number;
  #bytes = 0;
  #nextSeq = 1;
  dropped = 0;

  constructor(maxBytes = MAX_LOG_BYTES) {
    this.#maxBytes = maxBytes;
  }

  get entries(): LogEntry[] {
    return this.#stored.map(({ entry }) => entry);
  }

  get firstSeq(): number {
    return this.#stored[0]?.entry.seq ?? this.#nextSeq;
  }

  add(
    kind: Exclude<LogKind, 'system'>,
    data: Buffer,
    isBinary: boolean,
    limit: number,
    marks: Marks = {},
  ): LogEntry {
    const preview = previewOf(data, isBinary);
    const fields = { kind, preview, isBinary, isError: false, size: data.length };
    return this.#push({ ...unmarked, ...marks, ...fields }, data, limit);
  }

  addEvent(
    title: string,
    details: string,
    isError: boolean,
    limit: number,
    replyTo: number | null = null,
  ): LogEntry {
    const fields = {
      ...unmarked,
      replyTo,
      kind: 'system',
      preview: title,
      isBinary: false,
      isError,
      size: 0,
    } as const;
    return this.#push(fields, Buffer.from(details), limit);
  }

  #push(fields: Omit<LogEntry, 'seq' | 'at'>, data: Buffer, limit: number): LogEntry {
    const entry: LogEntry = { ...fields, seq: this.#nextSeq++, at: Date.now() };
    this.#stored.push({ entry, data });
    this.#bytes += data.length;
    // The newest message stays, however large it is.
    while (
      this.#stored.length > 1 &&
      (this.#stored.length > limit || this.#bytes > this.#maxBytes)
    ) {
      this.#bytes -= this.#stored.shift()?.data.length ?? 0;
      this.dropped++;
    }
    return entry;
  }

  /** Changes what is said about a message. Undefined if it is gone. */
  setTags(seq: number, tags: string[]): LogEntry | undefined {
    const stored = this.find(seq);
    if (!stored) return undefined;
    stored.entry = { ...stored.entry, tags };
    return stored.entry;
  }

  clear(): void {
    this.#stored.length = 0;
    this.#bytes = 0;
    this.dropped = 0;
  }

  find(seq: number): Stored | undefined {
    return this.#stored[seq - this.firstSeq];
  }

  detail(seq: number): MessageDetail | undefined {
    const data = this.find(seq)?.data;
    return (
      data && {
        data: new Uint8Array(data.subarray(0, MAX_SHOWN_MESSAGE)),
        isCut: data.length > MAX_SHOWN_MESSAGE,
      }
    );
  }

  /** Looks through whole messages, not only what the list shows. */
  async search(text: string, after: number): Promise<number[]> {
    const wanted = text.toLowerCase();
    const found: number[] = [];
    let done = 0;
    for (const { entry, data } of [...this.#stored]) {
      if (entry.seq <= after) continue;
      const shown = entry.preview.toLowerCase();
      const isFound =
        shown.includes(wanted) ||
        entry.event?.toLowerCase().includes(wanted) === true ||
        entry.facts.some((fact) => fact.join(': ').toLowerCase().includes(wanted)) ||
        (!entry.isBinary && data.toString('utf8').toLowerCase().includes(wanted));
      if (isFound) found.push(entry.seq);
      done += data.length;
      if (done > SEARCH_STEP) {
        done = 0;
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    return found;
  }

  /** The log as JSON, in pieces, because all of it together can be too long for one text. */
  *asJson(): Generator<string> {
    yield '[';
    let isFirst = true;
    for (const { entry, data } of [...this.#stored]) {
      const { at, kind, isBinary, isError, preview, size, event, tags, replyTo, facts } = entry;
      const time = new Date(at).toISOString();
      const line =
        kind === 'system'
          ? { time, type: isError ? 'error' : 'event', title: preview, details: String(data) }
          : {
              ...{ number: entry.seq, time, type: kind },
              ...(event !== null && { event }),
              ...(tags.length > 0 && { notes: tags }),
              ...(replyTo !== null && { answersNumber: replyTo }),
              ...(facts.length > 0 && { properties: facts }),
              ...{ size, encoding: isBinary ? 'base64' : 'text' },
              data: data.toString(isBinary ? 'base64' : 'utf8'),
            };
      yield `${isFirst ? '' : ','}\n  ${JSON.stringify(line)}`;
      isFirst = false;
    }
    yield '\n]\n';
  }
}
