import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Info,
  Pause,
  Play,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { formatBytes, formatJson, isJson } from '../../../../shared/format.ts';
import { hexDump, MAX_WRITTEN_BYTES, toBase64 } from '../../../../shared/realtime/bytes.ts';
import {
  phaseLabels,
  type ConnectionStatus,
  type LogEntry,
  type LogKind,
  type MessageDetail,
} from '../../../../shared/realtime/connection.ts';
import {
  attempt,
  copyText,
  exportMessages,
  openSettings,
  saveMessageToFile,
} from '../../lib/actions.ts';
import { api, messageOf, unwrap } from '../../lib/api.ts';
import { useSize } from '../../lib/useSize.ts';
import { useTabMemory } from '../../lib/useTabMemory.ts';
import { useConnections, type ConnectionView } from '../../stores/connections.ts';
import { notify } from '../../stores/ui.ts';
import { CodeEditor } from '../CodeEditor.tsx';
import { Button, inputStyle, Note } from '../ui.tsx';
import { PhaseIcon } from './ConnectionBar.tsx';
import { Swatch } from './Swatch.tsx';

const ROW = 26;
const DETAIL = 260;
/** Rows drawn above and below what is in view, so that scrolling shows no gaps. */
const EXTRA = 10;
const SEARCH_MS = 300;

const kindLabels: Record<LogKind, string> = {
  sent: 'Sent',
  received: 'Received',
  system: 'Event',
};
const filters: [LogKind | 'all', string][] = [
  ['all', 'All'],
  ['sent', 'Sent'],
  ['received', 'Received'],
  ['system', 'System'],
];

const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
});

export function MessageLog({ tabId, isMqtt = false }: { tabId: string; isMqtt?: boolean }) {
  const view = useConnections((s) => s[tabId]);
  if (!view) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-muted">
        Connect to see messages here.
      </div>
    );
  }
  return <Log tabId={tabId} view={view} isMqtt={isMqtt} />;
}

/** The numbers of the messages that contain a text, kept up to date. Undefined while empty. */
function useSearch(tabId: string, text: string): ReadonlySet<number> | undefined {
  const [found, setFound] = useState<{ text: string; seqs: ReadonlySet<number> }>();
  useEffect(() => {
    if (text === '') return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let after = 0;
    let isFirst = true;
    const seqs = new Set<number>();
    const look = async () => {
      const last = useConnections.getState()[tabId]?.entries.at(-1)?.seq ?? 0;
      if (last > after || isFirst) {
        const added = await unwrap(api.searchMessages({ tabId, text, after }));
        if (!isCurrent) return;
        after = last;
        for (const seq of added) seqs.add(seq);
        if (added.length > 0 || isFirst) setFound({ text, seqs: new Set(seqs) });
        isFirst = false;
      }
      timer = setTimeout(run, SEARCH_MS);
    };
    const run = () => attempt(look);
    // Waits a moment while the user is typing.
    timer = setTimeout(run, 150);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [tabId, text]);
  if (text === '') return undefined;
  return found?.text === text ? found.seqs : new Set();
}

function Log({ tabId, view, isMqtt }: { tabId: string; view: ConnectionView; isMqtt: boolean }) {
  const [filter, setFilter] = useTabMemory<LogKind | 'all'>(`${tabId}:filter`, 'all');
  const [search, setSearch] = useTabMemory(`${tabId}:search`, '');
  /** What was there when the display was paused. */
  const [paused, setPaused] = useTabMemory<ConnectionView | undefined>(
    `${tabId}:paused`,
    undefined,
  );
  const [event, setEvent] = useTabMemory(`${tabId}:event`, '');
  const found = useSearch(tabId, search.trim());
  const { entries, dropped } = paused ?? view;
  const names = useMemo(() => eventNames(entries, event), [entries, event]);
  const rows = useMemo(
    () =>
      filter === 'all' && !found && event === ''
        ? entries
        : entries.filter(
            (entry) =>
              (filter === 'all' || entry.kind === filter) &&
              (event === '' || entry.event === event) &&
              (!found || found.has(entry.seq)),
          ),
    [entries, filter, event, found],
  );
  const lastShown = paused?.entries.at(-1)?.seq ?? 0;
  const waiting = paused ? view.entries.filter(({ seq }) => seq > lastShown).length : 0;
  return (
    <section aria-label="Messages" className="flex h-full flex-col">
      <StatusLine status={view.status} />
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line px-2 py-1">
        <input
          type="search"
          aria-label="Search messages"
          placeholder="Search messages"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className={`${inputStyle} h-6 w-44 text-xs`}
        />
        <div role="group" aria-label="Messages to show" className="flex gap-1">
          {filters.map(([value, label]) => (
            <Button
              key={value}
              variant="quiet"
              aria-pressed={filter === value}
              className="h-6 px-2 text-xs"
              onClick={() => setFilter(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        {names.length > 0 && (
          <select
            aria-label={isMqtt ? 'Topic to show' : 'Event to show'}
            value={event}
            onChange={({ target }) => setEvent(target.value)}
            className={`${inputStyle} h-6 max-w-40 px-1 text-xs`}
          >
            <option value="">{isMqtt ? 'Any topic' : 'Any event'}</option>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="quiet"
            className="h-6 px-2 text-xs"
            onClick={() => setPaused(paused ? undefined : view)}
          >
            {paused ? <Play size={12} /> : <Pause size={12} />}
            {paused ? `Resume${waiting > 0 ? ` (${waiting} new)` : ''}` : 'Pause'}
          </Button>
          <Button
            variant="quiet"
            className="h-6 px-2 text-xs"
            onClick={() => {
              setPaused(undefined);
              attempt(() => unwrap(api.clearMessages({ tabId })));
            }}
          >
            Clear
          </Button>
          <Button
            variant="quiet"
            className="h-6 px-2 text-xs"
            title="Save the whole log as JSON"
            onClick={() => exportMessages(tabId)}
          >
            Export…
          </Button>
        </div>
      </div>
      {dropped > 0 && (
        <p className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-1 text-xs text-muted">
          {dropped.toLocaleString()} older {dropped === 1 ? 'message was' : 'messages were'} removed
          to save memory.
          <Button variant="quiet" className="h-5 px-1.5 text-xs" onClick={openSettings}>
            Change the limit
          </Button>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="p-6 text-center text-muted">
          {entries.length === 0 ? 'No messages yet.' : 'No message matches.'}
        </p>
      ) : (
        <Rows tabId={tabId} rows={rows} entries={entries} />
      )}
    </section>
  );
}

const MAX_NAMES = 200;

/** The events that are in the log, for the filter. The chosen one stays, also after clearing. */
function eventNames(entries: readonly LogEntry[], chosen: string): string[] {
  const names = new Set(chosen === '' ? [] : [chosen]);
  for (const { event } of entries) {
    if (event !== null) names.add(event);
    if (names.size >= MAX_NAMES) break;
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

function useNow(isRunning: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isRunning) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [isRunning]);
  return now;
}

/** Minutes and seconds, such as "4:05", with hours if there are any. */
function clockTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  const hours = Math.floor(seconds / 3600);
  if (hours > 0) parts.unshift(hours);
  return parts.map((part, i) => (i === 0 ? part : String(part).padStart(2, '0'))).join(':');
}

function StatusLine({ status }: { status: ConnectionStatus }) {
  const { phase, since, retry, info, failure } = status;
  const now = useNow(phase === 'connected' || phase === 'reconnecting');
  const wait = retry ? Math.max(0, Math.ceil((retry.at - now) / 1000)) : 0;
  return (
    <div className="shrink-0 border-b border-line px-3 py-1.5 text-xs">
      <p className="flex flex-wrap items-center gap-x-3">
        <span role="status" className="flex items-center gap-1.5 text-[13px] font-semibold">
          <PhaseIcon phase={phase} />
          {phaseLabels[phase]}
        </span>
        {phase === 'connected' && <span className="text-muted">for {clockTime(now - since)}</span>}
        {retry && (
          <span className="text-muted">
            Attempt {retry.attempt} of {retry.maxAttempts}
            {wait > 0 ? ` in ${wait} s` : ', now'}
          </span>
        )}
        {info.map(([label, value]) => (
          <span key={label} className="select-text">
            <span className="text-muted">{label}: </span>
            {value}
          </span>
        ))}
      </p>
      {failure && (
        <div {...(phase === 'error' && { role: 'alert' })} className="mt-1 flex gap-2 select-text">
          <AlertCircle size={14} className="mt-px shrink-0 text-danger" />
          <div className="min-w-0">
            <p className="text-[13px] break-words">{failure.title}</p>
            {failure.detail && (
              <p className="line-clamp-3 font-mono break-words">{failure.detail}</p>
            )}
            {failure.hints.map((hint) => (
              <p key={hint} className="break-words text-muted">
                {hint}
              </p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Position of the first row that is not older. */
function indexOfSeq(rows: readonly LogEntry[], seq: number): number {
  let [low, high] = [0, rows.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle]?.seq ?? Infinity) < seq) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Draws only the rows in view, because there can be a hundred thousand. */
function Rows({
  tabId,
  rows,
  entries,
}: {
  tabId: string;
  /** Those that match the filters. */
  rows: readonly LogEntry[];
  entries: readonly LogEntry[];
}) {
  const [sizeRef, { height }] = useSize();
  const list = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [openSeq, setOpenSeq] = useState<number>();
  /** The row that Tab goes to. Arrow keys move it. */
  const [current, setCurrent] = useState<number>();
  const [isFollowing, setFollowing] = useState(true);
  const lastTop = useRef(0);
  const shown = useRef(rows);

  const openIndex = openSeq === undefined ? -1 : indexOfSeq(rows, openSeq);
  const isOpenHere = rows[openIndex]?.seq === openSeq && openSeq !== undefined;
  const offsetOf = (index: number) => index * ROW + (isOpenHere && index > openIndex ? DETAIL : 0);
  const total = offsetOf(rows.length);
  /** The row at a height, where the open message counts as its own row. */
  const rowAt = (y: number) => {
    const plain = Math.floor(y / ROW);
    if (!isOpenHere || plain <= openIndex) return plain;
    return Math.max(openIndex, Math.floor((y - DETAIL) / ROW));
  };
  const first = Math.max(0, rowAt(top) - EXTRA);
  const last = Math.min(rows.length, rowAt(top + height) + EXTRA + 1);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const before = shown.current;
    shown.current = rows;
    if (isFollowing) element.scrollTop = element.scrollHeight;
    else if (before !== rows && rows[0] && before[0] && rows[0].seq > before[0].seq) {
      // Older rows were removed above. What the user is reading stays in place.
      element.scrollTop -= indexOfSeq(before, rows[0].seq) * ROW;
    }
    lastTop.current = element.scrollTop;
  }, [rows, isFollowing, height, total]);

  const focusRow = (index: number) => {
    const row = rows[Math.min(Math.max(index, 0), rows.length - 1)];
    const element = list.current;
    if (!row || !element) return;
    setFollowing(false);
    setCurrent(row.seq);
    const at = offsetOf(rows.indexOf(row));
    if (at < element.scrollTop) element.scrollTop = at;
    else if (at + ROW > element.scrollTop + height) element.scrollTop = at + ROW - height;
    // It may only be drawn after scrolling.
    requestAnimationFrame(() =>
      element.querySelector<HTMLElement>(`[data-seq="${row.seq}"]`)?.focus({ preventScroll: true }),
    );
  };

  const goTo = (seq: number) => {
    const index = indexOfSeq(rows, seq);
    if (rows[index]?.seq !== seq) {
      notify({ tone: 'info', message: 'That message is hidden by the filters.' });
      return;
    }
    setOpenSeq(seq);
    focusRow(index);
  };

  const visible = rows.slice(first, last);
  const tabStop = visible.some(({ seq }) => seq === current)
    ? current
    : rows[Math.min(rowAt(top) + 1, rows.length - 1)]?.seq;
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={(element) => {
          list.current = element;
          const stop = sizeRef(element);
          return () => {
            list.current = null;
            stop?.();
          };
        }}
        className="h-full overflow-y-auto"
        style={{ overflowAnchor: 'none' }}
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          setTop(scrollTop);
          const isAtEnd = scrollTop + clientHeight >= scrollHeight - 4;
          if (isAtEnd) setFollowing(true);
          else if (scrollTop < lastTop.current) setFollowing(false);
          lastTop.current = scrollTop;
        }}
        onKeyDown={(event) => {
          const seq = (event.target as HTMLElement).dataset['seq'];
          if (seq === undefined) return;
          const index = indexOfSeq(rows, Number(seq));
          const targets: Record<string, number> = {
            ArrowUp: index - 1,
            ArrowDown: index + 1,
            Home: 0,
            End: rows.length - 1,
          };
          const next = targets[event.key];
          if (next === undefined) return;
          event.preventDefault();
          focusRow(next);
        }}
      >
        <ol aria-label="Messages" className="relative" style={{ height: total }}>
          {visible.map((entry, i) => (
            <li key={entry.seq} className="absolute inset-x-0" style={{ top: offsetOf(first + i) }}>
              <Row
                entry={entry}
                isOpen={entry.seq === openSeq}
                isTabStop={entry.seq === tabStop}
                onToggle={() => {
                  // It would be pushed out of view by the next message.
                  setFollowing(false);
                  setCurrent(entry.seq);
                  setOpenSeq(entry.seq === openSeq ? undefined : entry.seq);
                }}
              />
              {entry.seq === openSeq && (
                <Detail tabId={tabId} entry={entry} links={linksOf(entry, entries)} onGoTo={goTo} />
              )}
            </li>
          ))}
        </ol>
      </div>
      {!isFollowing && (
        <Button
          className="absolute right-4 bottom-3 h-6 px-2 text-xs shadow-md"
          onClick={() => setFollowing(true)}
        >
          <ArrowDown size={12} /> Newest
        </Button>
      )}
    </div>
  );
}

interface MessageLink {
  label: string;
  seq: number;
}

/** From a message to its acknowledgement, and back. */
function linksOf({ seq, replyTo }: LogEntry, entries: readonly LogEntry[]): MessageLink[] {
  if (replyTo !== null) return [{ label: 'Show the message', seq: replyTo }];
  const answer = entries.find((entry) => entry.replyTo === seq && entry.kind === 'received');
  return answer ? [{ label: 'Show the acknowledgement', seq: answer.seq }] : [];
}

const icons = { sent: ArrowUp, received: ArrowDown, system: Info };
const iconColors = { sent: 'text-info', received: 'text-success', system: 'text-muted' };

function Row({
  entry: { seq, at, kind, preview, size, isError, isBinary, event, tags, color },
  isOpen,
  isTabStop,
  onToggle,
}: {
  entry: LogEntry;
  isOpen: boolean;
  isTabStop: boolean;
  onToggle: () => void;
}) {
  const Icon = isError ? AlertCircle : icons[kind];
  const Arrow = isOpen ? ChevronDown : ChevronRight;
  const isSystem = kind === 'system';
  return (
    <button
      type="button"
      data-seq={seq}
      tabIndex={isTabStop ? 0 : -1}
      aria-expanded={isOpen}
      onClick={onToggle}
      style={{ height: ROW }}
      className="flex w-full items-center gap-2 border-b border-line px-2 text-left text-xs hover:bg-raised focus-visible:-outline-offset-2"
    >
      <Arrow size={12} className="shrink-0 text-muted" />
      <Icon size={13} className={`shrink-0 ${isError ? 'text-danger' : iconColors[kind]}`} />
      <span className="sr-only">{isError ? 'Error' : kindLabels[kind]}</span>
      {color && <Swatch color={color} />}
      {event !== null && (
        <span className="max-w-[35%] shrink-0 truncate font-mono font-semibold">{event}</span>
      )}
      <span
        className={`min-w-0 flex-1 truncate ${isSystem ? '' : 'font-mono'} ${isError ? 'text-danger' : ''}`}
      >
        {preview || <span className="text-muted">{event === null ? '(empty)' : '(no data)'}</span>}
      </span>
      {tags.map((tag) => (
        <span key={tag} className="shrink-0 text-muted">
          {tag}
        </span>
      ))}
      {isBinary && <span className="shrink-0 text-muted">binary</span>}
      {!isSystem && <span className="shrink-0 text-muted">{formatBytes(size)}</span>}
      <time dateTime={new Date(at).toISOString()} className="shrink-0 text-muted tabular-nums">
        {clock.format(at)}
      </time>
    </button>
  );
}

type Mode = 'json' | 'text' | 'hex' | 'base64';
const modeLabels: Record<Mode, string> = {
  json: 'Pretty',
  text: 'Text',
  hex: 'Hex',
  base64: 'Base64',
};

function Detail({
  tabId,
  entry,
  links,
  onGoTo,
}: {
  tabId: string;
  entry: LogEntry;
  links: readonly MessageLink[];
  onGoTo: (seq: number) => void;
}) {
  const { seq, kind, isBinary, size, preview, facts } = entry;
  const [detail, setDetail] = useState<MessageDetail>();
  const [error, setError] = useState<string>();
  const [chosen, setMode] = useState<Mode>();
  useEffect(() => {
    let isCurrent = true;
    unwrap(api.getMessage({ tabId, seq })).then(
      (found) => isCurrent && setDetail(found),
      (cause: unknown) => isCurrent && setError(messageOf(cause)),
    );
    return () => {
      isCurrent = false;
    };
  }, [tabId, seq]);

  const isSystem = kind === 'system';
  const text = useMemo(() => new TextDecoder().decode(detail?.data), [detail]);
  const canFormat = detail?.isCut === false && !isSystem && isJson(text);
  const mode = chosen ?? (canFormat ? 'json' : isBinary ? 'hex' : 'text');
  const isShortened = mode !== 'json' && mode !== 'text' && size > MAX_WRITTEN_BYTES;
  const content = useMemo(() => {
    if (!detail) return '';
    const start = detail.data.subarray(0, MAX_WRITTEN_BYTES);
    if (mode === 'hex') return hexDump(start);
    if (mode === 'base64') return toBase64(start);
    if (mode === 'json') return formatJson(text);
    return isSystem ? text || preview : text;
  }, [detail, mode, text, isSystem, preview]);
  const modes: Mode[] = isSystem
    ? []
    : [...(canFormat ? (['json'] as const) : []), 'text', 'hex', 'base64'];
  const cut = isShortened ? MAX_WRITTEN_BYTES : detail?.isCut ? detail.data.length : undefined;
  return (
    <div className="flex flex-col border-b border-line bg-panel" style={{ height: DETAIL }}>
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        <div role="group" aria-label="Show message as" className="flex gap-1">
          {modes.map((value) => (
            <Button
              key={value}
              variant="quiet"
              aria-pressed={mode === value}
              className="h-6 px-2 text-xs"
              onClick={() => setMode(value)}
            >
              {modeLabels[value]}
            </Button>
          ))}
        </div>
        {cut !== undefined && (
          <span className="min-w-0 truncate px-2 text-xs text-muted">
            Showing the first {formatBytes(cut)} of {formatBytes(size)}. Save it to see all.
          </span>
        )}
        <div className="ml-auto flex gap-1">
          {links.map(({ label, seq }) => (
            <Button
              key={label}
              variant="quiet"
              className="h-6 px-2 text-xs"
              onClick={() => onGoTo(seq)}
            >
              {label}
            </Button>
          ))}
          <Button
            variant="quiet"
            className="h-6 px-2 text-xs"
            disabled={!detail}
            onClick={() => copyText(content)}
          >
            Copy
          </Button>
          {!isSystem && (
            <Button
              variant="quiet"
              className="h-6 px-2 text-xs"
              onClick={() => saveMessageToFile(tabId, seq)}
            >
              Save to file…
            </Button>
          )}
        </div>
      </div>
      {facts.length > 0 && (
        <dl
          aria-label="Properties"
          tabIndex={0}
          className="flex max-h-20 shrink-0 flex-wrap gap-x-4 overflow-y-auto border-t border-line px-3 py-1 text-xs select-text"
        >
          {facts.map(([name, value], i) => (
            <div key={i} className="flex min-w-0 gap-1">
              <dt className="shrink-0 text-muted">{name}:</dt>
              <dd className="font-mono break-all">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="min-h-0 flex-1 border-t border-line">
        {error ? (
          <Note role="alert" className="p-3">
            {error}
          </Note>
        ) : (
          detail && (
            <CodeEditor
              key={mode}
              label="Message content"
              value={content}
              language={mode === 'json' ? 'json' : 'plaintext'}
            />
          )
        )}
      </div>
    </div>
  );
}
