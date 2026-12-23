import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { formatDuration } from '../../../shared/format.ts';
import type { HeaderList } from '../../../shared/records.ts';
import { clearConsole, useConsole, type ScriptEntry, type SentEntry } from '../stores/console.ts';
import { LogLines } from './TestResults.tsx';
import { useUi } from '../stores/ui.ts';
import { Button, IconButton, statusColor } from './ui.tsx';

const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

/** Shows every request exactly as it was sent, redirects included, and what scripts wrote. */
export function ConsolePanel() {
  const entries = useConsole((s) => s.entries);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Must not be returned: it gives a promise in recent Chrome, not a clean-up function.
    void end.current?.scrollIntoView({ block: 'end' });
  }, [entries]);
  return (
    <section aria-label="Console" className="flex h-full flex-col bg-canvas">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-line bg-panel pr-2 pl-3">
        <h2 className="font-semibold">Console</h2>
        <div className="flex items-center gap-1">
          <Button variant="quiet" className="h-6 px-2 text-xs" onClick={clearConsole}>
            Clear
          </Button>
          <IconButton
            label="Close console"
            onClick={() => useUi.setState({ isConsoleOpen: false })}
          >
            <X size={14} />
          </IconButton>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto font-mono text-xs select-text">
        {entries.length === 0 && (
          <p className="p-4 font-sans text-muted">
            Requests you send are listed here in full, with what scripts write.
          </p>
        )}
        {entries.map((entry) =>
          entry.type === 'sent' ? (
            <Entry key={entry.id} entry={entry} />
          ) : (
            <ScriptLines key={entry.id} entry={entry} />
          ),
        )}
        <div ref={end} />
      </div>
    </section>
  );
}

const ScriptLines = ({ entry: { sentAt, source, lines } }: { entry: ScriptEntry }) => (
  <article className="border-b border-line py-1 pr-2 pl-7">
    <h3 className="text-muted">
      {timeFormat.format(sentAt)} {source}
    </h3>
    <LogLines lines={lines} />
  </article>
);

function Entry({ entry: { sentAt, exchange, failure } }: { entry: SentEntry }) {
  const [isOpen, setOpen] = useState(false);
  const { method, url, via, status, statusText, timing } = exchange;
  const Arrow = isOpen ? ChevronDown : ChevronRight;
  return (
    <article className="border-b border-line">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
        className="flex min-h-7 w-full items-center gap-2 px-2 text-left hover:bg-hover"
      >
        <Arrow size={12} className="shrink-0 text-muted" />
        <span className="text-muted">{timeFormat.format(sentAt)}</span>
        <span className="font-semibold">{method}</span>
        <span className="min-w-0 flex-1 truncate">{url}</span>
        <span className={status ? statusColor(status) : 'text-danger'}>{status ?? 'Failed'}</span>
        <span className="text-muted">{formatDuration(timing.total)}</span>
      </button>
      {isOpen && (
        <div className="space-y-3 px-7 pb-3">
          {failure && <p className="text-danger">{failure.title}</p>}
          {via && <p className="text-muted">Through the proxy {via}</p>}
          <Block title="Request headers" headers={exchange.requestHeaders} />
          {exchange.requestBody && (
            <div>
              <h3 className="mb-0.5 text-muted">Request body</h3>
              <pre className="max-h-60 overflow-auto break-all whitespace-pre-wrap">
                {exchange.requestBody}
              </pre>
            </div>
          )}
          {status !== null && (
            <Block title={`Response: ${status} ${statusText}`} headers={exchange.responseHeaders} />
          )}
        </div>
      )}
    </article>
  );
}

function Block({ title, headers }: { title: string; headers: HeaderList }) {
  return (
    <div>
      <h3 className="mb-0.5 text-muted">{title}</h3>
      {headers.map(([name, value], index) => (
        <p key={index} className="break-all">
          <span className="text-accent">{name}:</span> {value}
        </p>
      ))}
    </div>
  );
}
