import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { HistoryEntry } from '../../../shared/history.ts';
import { attempt, openHistoryEntry } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { activeWorkspace, useReady } from '../stores/data.ts';
import { openDialog } from '../stores/ui.ts';
import { Button, IconButton, inputStyle, methodColor, statusColor } from './ui.tsx';

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function dayName(time: number): string {
  const startOfDay = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((startOfDay(new Date()) - startOfDay(new Date(time))) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return dayFormat.format(time);
}

export function HistorySidebar() {
  const workspaceId = useReady((s) => activeWorkspace(s).id);
  const [search, setSearch] = useState('');
  const [entries, setEntries] = useState<HistoryEntry[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isCurrent = true;
    const load = () => {
      unwrap(api.listHistory({ workspaceId, search })).then(
        (list) => isCurrent && (setEntries(list), setError(undefined)),
        (cause: unknown) => isCurrent && setError(messageOf(cause)),
      );
    };
    load();
    const stop = api.onEvent((event) => {
      if (event.type === 'history' && event.workspaceId === workspaceId) load();
    });
    return () => {
      isCurrent = false;
      stop();
    };
  }, [workspaceId, search]);

  const days = Map.groupBy(entries ?? [], (entry) => dayName(entry.sentAt));
  const askToClear = () =>
    openDialog({
      kind: 'confirm',
      title: 'Clear history?',
      message: 'This removes the whole history of this workspace. It cannot be undone.',
      confirm: 'Clear history',
      run: () => attempt(() => unwrap(api.clearHistory({ workspaceId }))),
    });

  return (
    <nav aria-label="History" className="flex h-full flex-col bg-panel">
      <div className="flex h-11 items-center justify-between pr-2 pl-4">
        <h2 className="font-semibold">History</h2>
        {entries && entries.length > 0 && (
          <Button variant="quiet" className="px-2" onClick={askToClear}>
            Clear
          </Button>
        )}
      </div>
      <div className="px-2 pb-2">
        <input
          type="search"
          aria-label="Search history"
          placeholder="Search by URL or method"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className={`${inputStyle} w-full`}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {error && (
          <p role="alert" className="p-3 text-danger">
            {error}
          </p>
        )}
        {entries?.length === 0 && (
          <p className="p-4 text-center text-muted">
            {search ? 'No request matches.' : 'Requests you send appear here.'}
          </p>
        )}
        {[...days].map(([day, list]) => (
          <section key={day} aria-label={day}>
            <h3 className="px-2 pt-2 pb-1 text-xs text-muted">{day}</h3>
            <ul>
              {list.map((entry) => (
                <Entry key={entry.id} entry={entry} />
              ))}
            </ul>
          </section>
        ))}
        {entries?.length === 500 && (
          <p className="p-3 text-center text-xs text-muted">
            Only the newest 500 are listed. Search to find older ones.
          </p>
        )}
      </div>
    </nav>
  );
}

function Entry({ entry }: { entry: HistoryEntry }) {
  const { id, method, url, status, error, sentAt } = entry;
  return (
    <li className="group flex h-7 items-center rounded pr-1 hover:bg-hover">
      <button
        type="button"
        title={`${method} ${url}\n${status ?? error} at ${timeFormat.format(sentAt)}`}
        onClick={() => openHistoryEntry(id)}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded px-2 text-left"
      >
        <span
          className={`w-9 shrink-0 overflow-hidden text-[10px] font-bold ${methodColor(method)}`}
        >
          {method.slice(0, 5)}
        </span>
        <span className="min-w-0 flex-1 truncate">{url.replace(/^https?:\/\//, '')}</span>
        <span className={`text-[10px] font-bold ${status ? statusColor(status) : 'text-danger'}`}>
          {status ?? 'ERR'}
        </span>
      </button>
      <IconButton
        label={`Remove ${method} ${url} from history`}
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => attempt(() => unwrap(api.deleteHistoryEntry({ id })))}
      >
        <Trash2 size={13} />
      </IconButton>
    </li>
  );
}
