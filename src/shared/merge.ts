import { requestContentFields, type RequestContent } from './requests.ts';

/** The URL, its parameters and its path variables show the same thing, so they go together. */
const together: Readonly<Record<string, string>> = { params: 'url', pathVariables: 'url' };
/** An item is in one place, however many fields say so. */
const groupOf = (field: string): string => together[field] ?? field;

const labels: Readonly<Record<string, string>> = {
  url: 'URL and parameters',
  method: 'Method',
  headers: 'Headers',
  body: 'Body',
  auth: 'Auth',
  settings: 'Request settings',
  connection: 'Connection settings',
  listeners: 'Events and subscriptions',
  messages: 'Saved messages',
  description: 'Description',
  preRequestScript: 'Pre-request script',
  testScript: 'Test script',
  name: 'Name',
  key: 'Name',
  value: 'Value',
  content: 'Text',
  enabled: 'On or off',
  isSecret: 'Secret',
};
export const fieldLabel = (field: string): string => labels[groupOf(field)] ?? field;

/** Fields in `mine` that someone else has changed as well. */
export function overlapping(mine: readonly string[], theirs: readonly string[]): string[] {
  const changed = new Set(theirs.map(groupOf));
  return mine.filter((field) => changed.has(groupOf(field)));
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const groups = [...new Set(requestContentFields.map(groupOf))];
export type ContentGroup = string;

const pick = (content: RequestContent, group: ContentGroup): Partial<RequestContent> =>
  Object.fromEntries(
    requestContentFields
      .filter((field) => groupOf(field) === group)
      .map((field) => [field, content[field]]),
  );

export interface Rebased {
  /** Our edits, with what others changed elsewhere. */
  draft: RequestContent;
  /** What our edits are now based on. */
  base: RequestContent;
  /** Parts that both changed. Here `draft` keeps ours, and `base` stays what it was. */
  conflicts: ContentGroup[];
}

/** Brings unsaved edits up to date with a newer version of the request. */
export function rebase(base: RequestContent, mine: RequestContent, now: RequestContent): Rebased {
  const result: Rebased = { draft: mine, base, conflicts: [] };
  for (const group of groups) {
    const [was, own, theirs] = [pick(base, group), pick(mine, group), pick(now, group)];
    if (isSame(was, theirs)) continue;
    if (isSame(was, own)) result.draft = { ...result.draft, ...theirs };
    else if (!isSame(own, theirs)) {
      result.conflicts.push(group);
      continue;
    }
    result.base = { ...result.base, ...theirs };
  }
  return result;
}

/** Settles one conflict. Taking theirs drops our edit of that part. */
export function settle(
  { base, draft }: Pick<Rebased, 'base' | 'draft'>,
  now: RequestContent,
  group: ContentGroup,
  keep: 'mine' | 'theirs',
): Pick<Rebased, 'base' | 'draft'> {
  const theirs = pick(now, group);
  return {
    base: { ...base, ...theirs },
    draft: keep === 'theirs' ? { ...draft, ...theirs } : draft,
  };
}
