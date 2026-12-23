import { Pencil } from 'lucide-react';
import type { Person } from '../../../shared/lan.ts';
import { useReady } from '../stores/data.ts';
import { Tooltip } from './ui.tsx';

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  const first = [...(words[0] ?? '?')][0] ?? '?';
  const last = words.length > 1 ? ([...(words.at(-1) ?? '')][0] ?? '') : '';
  return (first + last).toUpperCase();
};

const looks = ['bg-info', 'bg-live', 'bg-patch', 'bg-warning', 'bg-success'];
const order = new Map<string, number>();

/** Never the red of the brand. People differ until there are more than colors. */
function lookOf(deviceId: string): string {
  const place = order.get(deviceId) ?? order.size;
  order.set(deviceId, place);
  return looks[place % looks.length] ?? '';
}

function Avatar({
  person: { deviceId, name },
  isSmall = false,
}: {
  person: Pick<Person, 'deviceId' | 'name'>;
  isSmall?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full font-semibold text-canvas ${lookOf(deviceId)} ${
        isSmall ? 'size-4 text-[8px]' : 'size-5.5 text-[10px]'
      }`}
    >
      {initials(name)}
    </span>
  );
}

/**
 * Everyone else who is online in these projects and documents, or in any if left out. Someone
 * can be in a project and in a document shared from it, and is then listed once.
 */
export function usePeople(rootIds?: readonly (string | null)[]): Person[] {
  const presence = useReady((s) => s.lan.presence);
  const people = new Map<string, Person>();
  for (const { rootId, people: list } of presence) {
    if (rootIds && !rootIds.includes(rootId)) continue;
    for (const person of list) {
      if (!people.get(person.deviceId)?.itemId) people.set(person.deviceId, person);
    }
  }
  return [...people.values()];
}

const MAX_SHOWN = 4;

/** Who else is online in a project or document, and what they have open. */
export function OnlinePeople({ rootIds }: { rootIds: readonly (string | null)[] }) {
  const ready = useReady((s) => s);
  const people = usePeople(rootIds);
  if (people.length === 0) return null;
  const nameOf = (id: string) =>
    ready.requests.get(id)?.name ??
    ready.documents.get(id)?.name ??
    ready.folders.get(id)?.name ??
    ready.examples.get(id)?.name ??
    ready.environments.get(id)?.name ??
    ready.projects.get(id)?.name;
  const describe = ({ name, itemId, isEditing }: Person) => {
    const item = itemId && nameOf(itemId);
    if (!item) return `${name} is online`;
    return `${name} is ${isEditing ? 'editing' : 'viewing'} “${item}”`;
  };
  const rest = people.slice(MAX_SHOWN);
  return (
    <ul aria-label="People online" className="flex items-center gap-1 px-2">
      {people.slice(0, MAX_SHOWN).map((person) => (
        <li key={person.deviceId}>
          <Tooltip label={describe(person)}>
            <button type="button" aria-label={describe(person)} className="block rounded-full">
              <Avatar person={person} />
            </button>
          </Tooltip>
        </li>
      ))}
      {rest.length > 0 && (
        <li>
          <Tooltip label={rest.map(describe).join(', ')}>
            <button
              type="button"
              aria-label={rest.map(describe).join(', ')}
              className="text-xs text-muted"
            >
              +{rest.length}
            </button>
          </Tooltip>
        </li>
      )}
    </ul>
  );
}

/** Marks an item in the tree that someone has open or is editing. */
export function Viewers({ itemId }: { itemId: string }) {
  const people = usePeople().filter((person) => person.itemId === itemId);
  if (people.length === 0) return null;
  const list = (isEditing: boolean) =>
    people
      .filter((person) => person.isEditing === isEditing)
      .map(({ name }) => name)
      .join(', ');
  const [editing, open] = [list(true), list(false)];
  const text = [editing && `edited by ${editing}`, open && `open by ${open}`]
    .filter(Boolean)
    .join(', ');
  return (
    <span className="flex shrink-0 items-center gap-0.5" title={text}>
      <span className="sr-only">, {text}</span>
      {editing && <Pencil size={11} aria-hidden className="text-muted" />}
      {people.slice(0, 3).map((person) => (
        <Avatar key={person.deviceId} person={person} isSmall />
      ))}
    </span>
  );
}
