import { useEffect, useState } from 'react';
import type { ActivityEntry } from '../../../shared/activity.ts';
import { openPage, openRecord } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { dayName, timeFormat } from '../lib/dates.ts';
import { nameOfRoot, personName, useHost } from '../lib/sharing.ts';
import { useReady } from '../stores/data.ts';
import { Note } from './ui.tsx';

const RELOAD_MS = 300;

/** Who changed what in a project or document, newest first. */
export function ActivityPage({ rootId }: { rootId: string }) {
  const [entries, setEntries] = useState<ActivityEntry[]>();
  const [error, setError] = useState<string>();
  const name = useReady((s) => nameOfRoot(rootId, s));
  const isOnline = useHost(rootId)?.isOnline ?? true;

  useEffect(() => {
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () =>
      unwrap(api.getActivity({ rootId })).then(
        (list) => isCurrent && (setEntries(list), setError(undefined)),
        (cause: unknown) => isCurrent && setError(messageOf(cause)),
      );
    void load();
    const stop = api.onEvent(({ type }) => {
      if (type !== 'records') return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), RELOAD_MS);
    });
    return () => {
      isCurrent = false;
      clearTimeout(timer);
      stop();
    };
  }, [rootId, isOnline]);

  const days = Map.groupBy(entries ?? [], ({ at }) => dayName(at));
  return (
    <div className="p-6">
      <h1 className="truncate text-lg font-semibold">Activity in “{name}”</h1>
      <p className="mb-5 text-muted">Who changed what, and when. Values are not kept here.</p>
      {error && (
        <Note role="alert" className="mb-4">
          {error}
        </Note>
      )}
      {!entries && !error && <p className="text-muted">Loading…</p>}
      {entries?.length === 0 && <p className="text-muted">Nothing has changed yet.</p>}
      {[...days].map(([day, list]) => (
        <section key={day} aria-label={day} className="mb-5 max-w-2xl">
          <h2 className="mb-1 text-xs font-semibold text-muted">{day}</h2>
          <ul>
            {list.map((entry) => (
              <Entry key={entry.id} entry={entry} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Entry({ entry }: { entry: ActivityEntry }) {
  const { at, by, action, item, name, fields, others } = entry;
  const ready = useReady((s) => s);
  const known = personName(by.deviceId, ready);
  const who = known === 'Someone else' ? (by.name ?? known) : known;
  const parts = fields
    .map((field) => field.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()))
    .join(', ');
  const what = action === 'changed' && parts ? `changed ${parts} of` : action;
  const open = () =>
    item.type === 'project' || item.type === 'folder'
      ? openPage(item.type, item.id)
      : openRecord(item);
  const canOpen = item.type !== 'variable' && ready[`${item.type}s`].has(item.id);
  return (
    <li className="flex min-h-7 items-baseline gap-3 border-b border-line py-1">
      <time dateTime={new Date(at).toISOString()} className="w-16 shrink-0 text-xs text-muted">
        {timeFormat.format(at)}
      </time>
      <span className="min-w-0 flex-1 select-text">
        <span className="font-medium">{who}</span> {what} the {item.type}{' '}
        {canOpen ? (
          <button type="button" onClick={open} className="font-medium underline">
            {name ?? 'without a name'}
          </button>
        ) : (
          <span>{name ? `“${name}”` : '(no longer here)'}</span>
        )}
        {others > 0 && ` and ${others} more ${others === 1 ? 'item' : 'items'}`}
      </span>
    </li>
  );
}
