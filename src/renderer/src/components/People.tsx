import type { Person } from '../../../shared/lan.ts';
import { useReady } from '../stores/data.ts';
import { Tooltip } from './ui.tsx';

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  const first = [...(words[0] ?? '?')][0] ?? '?';
  const last = words.length > 1 ? ([...(words.at(-1) ?? '')][0] ?? '') : '';
  return (first + last).toUpperCase();
};

function Avatar({ name, isSmall = false }: { name: string; isSmall?: boolean }) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-ink ${
        isSmall ? 'size-4 text-[8px]' : 'size-5.5 text-[10px]'
      }`}
    >
      {initials(name)}
    </span>
  );
}

const MAX_SHOWN = 4;

/** Who else is online in a project, and what they have open. */
export function OnlinePeople({ projectId }: { projectId: string | null }) {
  const ready = useReady((s) => s);
  const people = ready.lan.presence.find((p) => p.projectId === projectId)?.people ?? [];
  if (people.length === 0) return null;
  const nameOf = (id: string) =>
    ready.requests.get(id)?.name ??
    ready.folders.get(id)?.name ??
    ready.examples.get(id)?.name ??
    ready.environments.get(id)?.name ??
    ready.projects.get(id)?.name;
  const describe = ({ name, itemId }: Person) => {
    const item = itemId && nameOf(itemId);
    return item ? `${name} is viewing “${item}”` : `${name} is online`;
  };
  const rest = people.slice(MAX_SHOWN);
  return (
    <ul aria-label="People online" className="flex items-center gap-1 px-2">
      {people.slice(0, MAX_SHOWN).map((person) => (
        <li key={person.deviceId}>
          <Tooltip label={describe(person)}>
            <button type="button" aria-label={describe(person)} className="block rounded-full">
              <Avatar name={person.name} />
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

/** Marks an item in the tree that someone has open. */
export function Viewers({ projectId, itemId }: { projectId: string | undefined; itemId: string }) {
  const presence = useReady((s) => s.lan.presence);
  const people =
    presence
      .find((p) => p.projectId === projectId)
      ?.people.filter((person) => person.itemId === itemId) ?? [];
  if (people.length === 0) return null;
  const names = people.map(({ name }) => name).join(', ');
  return (
    <span className="flex shrink-0" title={`Open: ${names}`}>
      <span className="sr-only">, open by {names}</span>
      {people.slice(0, 3).map(({ deviceId, name }) => (
        <Avatar key={deviceId} name={name} isSmall />
      ))}
    </span>
  );
}
