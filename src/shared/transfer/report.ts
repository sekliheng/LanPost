import { z } from 'zod';

export const reportEntrySchema = z.object({
  kind: z.enum([
    /** Is not in the result. */
    'skipped',
    /** Is there, but not quite the same. */
    'changed',
    /** Needs something from the user. */
    'todo',
  ]),
  message: z.string(),
  /** Where, such as "Users / List users". The first ones only. */
  places: z.array(z.string()),
  count: z.number().int(),
});
export type ReportEntry = z.infer<typeof reportEntrySchema>;
export type ReportKind = ReportEntry['kind'];

export const reportLabels: Record<ReportKind, string> = {
  skipped: 'Left out',
  changed: 'Changed',
  todo: 'For you to do',
};

const MAX_PLACES = 50;
const MAX_MESSAGES = 500;

/** Collects everything that is lost or different. The same thing in many places is one entry. */
export class Report {
  readonly #entries = new Map<string, ReportEntry>();
  #more = 0;

  add(kind: ReportKind, message: string, place = ''): void {
    const key = `${kind} ${message}`;
    let entry = this.#entries.get(key);
    if (!entry) {
      if (this.#entries.size >= MAX_MESSAGES) {
        this.#more++;
        return;
      }
      entry = { kind, message, places: [], count: 0 };
      this.#entries.set(key, entry);
    }
    entry.count++;
    if (place !== '' && entry.places.length < MAX_PLACES && !entry.places.includes(place)) {
      entry.places.push(place);
    }
  }

  skipped(message: string, place?: string): void {
    this.add('skipped', message, place);
  }
  changed(message: string, place?: string): void {
    this.add('changed', message, place);
  }
  todo(message: string, place?: string): void {
    this.add('todo', message, place);
  }

  /** Names fields of a file that this app does not know. */
  unknown(source: Readonly<Record<string, unknown>>, known: ReadonlySet<string>, place = ''): void {
    for (const [key, value] of Object.entries(source)) {
      if (known.has(key) || value === undefined || value === null) continue;
      this.skipped(`The field “${key.slice(0, 60)}” is not supported.`, place);
    }
  }

  entries(): ReportEntry[] {
    const list = [...this.#entries.values()];
    if (this.#more > 0) {
      const message = 'There were more kinds of problems than can be listed here.';
      list.push({ kind: 'skipped', message, places: [], count: this.#more });
    }
    const order: ReportKind[] = ['skipped', 'changed', 'todo'];
    return list.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  }
}

/** A file that cannot be imported at all. The message is shown to the user. */
export class ImportError extends Error {
  override name = 'ImportError';
}

export type Fields = Record<string, unknown>;
/** Untrusted data as an object. Anything else counts as empty. */
export const asFields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : {};
export const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Text, numbers and yes or no, as text. Anything else is written as JSON. */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value);
}
export const has = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== '' &&
  !(Array.isArray(value) && value.length === 0);
