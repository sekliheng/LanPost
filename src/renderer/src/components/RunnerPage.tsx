import { AlertCircle, Check, ChevronDown, ChevronRight, FileUp, Minus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { formatBytes, formatDuration } from '../../../shared/format.ts';
import {
  countTests,
  MAX_ITERATIONS,
  type DataPreview,
  type RunExport,
  type RunResult,
  type RunState,
} from '../../../shared/runner.ts';
import { askToRun, attempt } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { listBelow, type RunRow } from '../lib/tree.ts';
import { useTabMemory } from '../lib/useTabMemory.ts';
import { linesByScript } from '../stores/console.ts';
import { useReady } from '../stores/data.ts';
import { startRun, useRuns, type RunView } from '../stores/runs.ts';
import { notify } from '../stores/ui.ts';
import { LogLines, TestResults } from './TestResults.tsx';
import { Button, Checkbox, HttpStatus, inputStyle, Menu, methodColor, Note } from './ui.tsx';

const PAGE = 100;

const stateLabels: Record<RunState, string> = {
  running: 'Running…',
  done: 'Finished',
  stopped: 'Stopped before the end',
  failed: 'Stopped by a problem in the app',
};

const toNumber = (text: string, min: number, max: number): number | undefined => {
  const value = Number(text);
  return text.trim() !== '' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : undefined;
};

/** Sends the requests of a project or folder in order, with their scripts. */
export function RunnerPage({ tabId, itemId }: { tabId: string; itemId: string }) {
  const project = useReady((s) => s.projects.get(itemId));
  const folder = useReady((s) => s.folders.get(itemId));
  const folders = useReady((s) => s.folders);
  const requests = useReady((s) => s.requests);
  const rows = useMemo(() => listBelow({ folders, requests }, itemId), [folders, requests, itemId]);
  const run = useRuns((s) => s[tabId]);
  const [skipped, setSkipped] = useTabMemory<ReadonlySet<string>>(`${tabId}:skipped`, new Set());
  const [iterations, setIterations] = useTabMemory(`${tabId}:iterations`, '1');
  const [delay, setDelay] = useTabMemory(`${tabId}:delay`, '0');
  const [stopOnFailure, setStopOnFailure] = useTabMemory(`${tabId}:stop`, false);
  const [data, setData] = useTabMemory<DataPreview | undefined>(`${tabId}:data`, undefined);

  const item = project ?? folder;
  if (!item) return <p className="p-8 text-muted">This item was deleted.</p>;

  const all = rows.filter((row) => row.type === 'request').map(({ id }) => id);
  const requestIds = all.filter((id) => !skipped.has(id));
  const count = toNumber(iterations, 1, MAX_ITERATIONS);
  const delayMs = toNumber(delay, 0, 3_600_000);
  const isRunning = run?.state === 'running';
  const canStart = requestIds.length > 0 && count !== undefined && delayMs !== undefined;

  const start = () => {
    if (!canStart || isRunning) return;
    attempt(async () => {
      const scripts = await startRun(tabId, {
        item: { type: project ? 'project' : 'folder', id: itemId },
        ...{ requestIds, iterations: count, delayMs, stopOnFailure },
        dataId: data?.dataId ?? null,
      });
      if (scripts.length > 0) askToRun(scripts, start);
    });
  };
  const forgetData = () => {
    if (data) void api.forgetData({ dataId: data.dataId });
    setData(undefined);
  };
  const chooseData = () =>
    attempt(async () => {
      const chosen = await unwrap(api.chooseData());
      if (!chosen) return;
      forgetData();
      setData(chosen);
      setIterations(String(Math.min(chosen.rowCount, MAX_ITERATIONS)));
    });
  const toggle = ({ requestIds: ids }: RunRow, isOn: boolean) => {
    const next = new Set(skipped);
    for (const id of ids) {
      if (isOn) next.delete(id);
      else next.add(id);
    }
    setSkipped(next);
  };

  return (
    <div className="flex h-full flex-col">
      <form
        className="shrink-0 border-b border-line p-4"
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
      >
        <div className="mb-3 flex items-center gap-3">
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">Run “{item.name}”</h1>
          {isRunning ? (
            <Button onClick={() => attempt(() => unwrap(api.stopRun({ runId: run.runId })))}>
              Stop
            </Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!canStart}>
              {run ? 'Run again' : 'Run'}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-6">
          <RequestChoice rows={rows} skipped={skipped} onToggle={toggle} />
          <div className="min-w-72 flex-1 space-y-3">
            <div className="flex flex-wrap items-end gap-4">
              <NumberField
                label="Iterations"
                value={iterations}
                onChange={setIterations}
                problem={count === undefined ? `From 1 to ${MAX_ITERATIONS}` : undefined}
              />
              <NumberField
                label="Delay between requests (ms)"
                value={delay}
                onChange={setDelay}
                problem={delayMs === undefined ? 'From 0 to 3600000' : undefined}
              />
              <label className="flex h-7 items-center gap-2">
                <Checkbox
                  label="Stop at the first failure"
                  checked={stopOnFailure}
                  onChange={(event) => setStopOnFailure(event.target.checked)}
                />
                Stop at the first failure
              </label>
            </div>
            <DataFileField
              data={data}
              iterations={count}
              onChoose={chooseData}
              onRemove={forgetData}
            />
          </div>
        </div>
      </form>
      {run ? (
        <Results key={run.runId} run={run} />
      ) : (
        <p className="p-8 text-center text-muted">
          {all.length === 0
            ? 'There are no requests in here yet.'
            : 'Results appear here. A request fails if it gets no response, or if a test or script fails.'}
        </p>
      )}
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  problem,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  problem: string | undefined;
}) {
  return (
    <label>
      <span className="mb-1 block text-xs text-muted">{label}</span>
      <input
        inputMode="numeric"
        value={value}
        aria-invalid={problem !== undefined}
        onChange={(event) => onChange(event.target.value)}
        className={`${inputStyle} w-28`}
      />
      {problem && <Note className="mt-1 text-xs">{problem}</Note>}
    </label>
  );
}

function RequestChoice({
  rows,
  skipped,
  onToggle,
}: {
  rows: readonly RunRow[];
  skipped: ReadonlySet<string>;
  onToggle: (row: RunRow, isOn: boolean) => void;
}) {
  const all: RunRow = {
    ...{ type: 'folder', id: 'all', name: 'All requests', method: '', depth: 0 },
    requestIds: rows.filter((row) => row.type === 'request').map(({ id }) => id),
  };
  return (
    <fieldset className="min-w-60 flex-1">
      <legend className="mb-1 text-xs text-muted">Requests, in the order they run</legend>
      <div className="max-h-44 overflow-y-auto rounded border border-line bg-canvas py-1">
        {[all, ...rows].map((row) => {
          const on = row.requestIds.filter((id) => !skipped.has(id)).length;
          return (
            <label
              key={row.id}
              className="flex h-6 items-center gap-2 pr-2 hover:bg-raised"
              style={{ paddingLeft: 8 + (row === all ? 0 : row.depth + 1) * 14 }}
            >
              <input
                type="checkbox"
                ref={(box) => {
                  if (box) box.indeterminate = on > 0 && on < row.requestIds.length;
                }}
                checked={on > 0 && on === row.requestIds.length}
                disabled={row.requestIds.length === 0}
                onChange={() => onToggle(row, on < row.requestIds.length)}
                className="size-3.5 shrink-0"
              />
              {row.type === 'request' && (
                <span className={`text-[10px] font-bold ${methodColor(row.method)}`}>
                  {row.method}
                </span>
              )}
              <span className={`truncate ${row.type === 'folder' ? 'font-medium' : ''}`}>
                {row.name}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function DataFileField({
  data,
  iterations,
  onChoose,
  onRemove,
}: {
  data: DataPreview | undefined;
  iterations: number | undefined;
  onChoose: () => void;
  onRemove: () => void;
}) {
  if (!data) {
    return (
      <div className="flex items-center gap-3">
        <Button onClick={onChoose}>
          <FileUp size={14} /> Choose a data file…
        </Button>
        <p className="text-xs text-muted">
          CSV or JSON. Each iteration uses one row, and its columns become variables.
        </p>
      </div>
    );
  }
  const { fileName, columns, rows, rowCount } = data;
  const uses = iterations ?? rowCount;
  return (
    <section aria-label="Data file">
      <div className="mb-1 flex items-center gap-2">
        <p className="min-w-0 truncate">
          {fileName}: {rowCount} {rowCount === 1 ? 'row' : 'rows'}
        </p>
        <Button className="h-6 px-2 text-xs" onClick={onChoose}>
          Change…
        </Button>
        <Button className="h-6 px-2 text-xs" onClick={onRemove}>
          Remove
        </Button>
      </div>
      <div
        tabIndex={0}
        aria-label="First rows"
        className="max-h-28 overflow-auto rounded border border-line"
      >
        <table className="text-left text-xs select-text">
          <thead className="text-muted">
            <tr>
              {columns.map((column) => (
                <th key={column} className="px-2 py-1 font-normal whitespace-nowrap">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-t border-line">
                {row.map((text, column) => (
                  <td key={column} className="max-w-60 truncate px-2 py-0.5">
                    {text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {uses > rowCount && (
        <p className="mt-1 text-xs text-muted">
          There are more iterations than rows, so the last row is used again.
        </p>
      )}
      {uses < rowCount && (
        <p className="mt-1 text-xs text-muted">
          Only the first {uses} of {rowCount} rows are used.
        </p>
      )}
    </section>
  );
}

function Results({ run: { runId, state, total, results } }: { run: RunView }) {
  const [onlyFailed, setOnlyFailed] = useState(false);
  /** Undefined follows the newest results while it runs. */
  const [chosenPage, setPage] = useState<number>();
  const failed = useMemo(() => results.filter((result) => result.isFailed), [results]);
  const tests = useMemo(() => countTests(results), [results]);
  const shown = onlyFailed ? failed : results;
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const page = Math.min(chosenPage ?? (state === 'running' ? pages - 1 : 0), pages - 1);
  const save = (format: RunExport) =>
    attempt(async () => {
      const name = await unwrap(api.exportRun({ runId, format }));
      if (name) notify({ tone: 'info', message: `Saved “${name}”` });
    });
  const filter = (isFailed: boolean, label: string) => (
    <Button
      variant="quiet"
      aria-pressed={onlyFailed === isFailed}
      className="h-6 px-2 text-xs"
      onClick={() => {
        setOnlyFailed(isFailed);
        setPage(undefined);
      }}
    >
      {label}
    </Button>
  );
  return (
    <section aria-label="Results" className="flex min-h-40 flex-1 flex-col">
      <progress
        aria-label="Progress"
        value={results.length}
        max={total}
        className="block h-1 w-full shrink-0 appearance-none [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-info"
      />
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-3 py-1.5">
        <p role="status" className="font-semibold">
          {stateLabels[state]}
        </p>
        <p>
          {results.length} of {total} done
        </p>
        <p>
          <span className="text-success">{tests.passed} tests passed</span>
          {', '}
          <span className={tests.failed > 0 ? 'text-danger' : 'text-muted'}>
            {tests.failed > 0 && <AlertCircle size={13} aria-hidden className="mr-1 inline" />}
            {tests.failed} failed
          </span>
          {tests.skipped > 0 && `, ${tests.skipped} skipped`}
        </p>
        <div className="ml-auto flex items-center gap-2">
          <div role="group" aria-label="Results to show" className="flex gap-1">
            {filter(false, 'All')}
            {filter(true, `Failed (${failed.length})`)}
          </div>
          <Menu
            align="end"
            entries={[
              { label: 'As JSON…', run: () => save('json') },
              { label: 'As CSV…', run: () => save('csv') },
            ]}
          >
            <Button className="h-6 px-2 text-xs" disabled={state === 'running'}>
              Export results
            </Button>
          </Menu>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {shown.length === 0 && (
          <p className="p-6 text-center text-muted">
            {onlyFailed ? 'No request failed.' : 'Waiting for the first response…'}
          </p>
        )}
        {shown.slice(page * PAGE, (page + 1) * PAGE).map((result) => (
          <ResultRow key={result.index} result={result} />
        ))}
      </div>
      {pages > 1 && (
        <nav
          aria-label="Pages of results"
          className="flex shrink-0 items-center justify-center gap-3 border-t border-line p-1.5"
        >
          <Button className="h-6" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span>
            Page {page + 1} of {pages}
          </span>
          <Button className="h-6" disabled={page === pages - 1} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </nav>
      )}
    </section>
  );
}

function ResultRow({ result }: { result: RunResult }) {
  const [isOpen, setOpen] = useState(false);
  const { iteration, path, name, method, url, status, statusText, timeMs, size } = result;
  const { error, report, isFailed, skipped } = result;
  const tests = countTests([result]);
  const count = tests.passed + tests.failed;
  const Arrow = isOpen ? ChevronDown : ChevronRight;
  return (
    <article className="border-b border-line">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
        className="flex min-h-7 w-full items-center gap-2 px-2 text-left hover:bg-raised"
      >
        <Arrow size={12} className="shrink-0 text-muted" />
        <Outcome kind={skipped ? 'skipped' : isFailed ? 'failed' : 'passed'} />
        <span className="w-10 shrink-0 text-muted" title={`Iteration ${iteration}`}>
          #{iteration}
        </span>
        <span className={`shrink-0 text-[10px] font-bold ${methodColor(method)}`}>{method}</span>
        <span className="min-w-0 flex-1 truncate">
          {path.length > 0 && <span className="text-muted">{path.join(' / ')} / </span>}
          {name}
        </span>
        {count > 0 && (
          <span className="shrink-0 text-xs text-muted">
            {tests.passed}/{count} tests
          </span>
        )}
        {status !== null ? (
          <HttpStatus status={status} className="text-xs" />
        ) : skipped ? (
          <span className="shrink-0 text-xs text-muted">Not HTTP</span>
        ) : (
          <Note className="shrink-0 text-xs">No response</Note>
        )}
        <span className="w-16 shrink-0 text-right text-xs text-muted">
          {formatDuration(timeMs)}
        </span>
      </button>
      {isOpen && (
        <div className="space-y-2 border-t border-line bg-panel py-2 pl-6">
          <div className="px-3 select-text">
            <p className="font-mono text-xs break-all">{url}</p>
            {skipped !== null ? (
              <p className="text-muted">{skipped}</p>
            ) : error !== null ? (
              <Note>{error}</Note>
            ) : (
              <p className="text-xs text-muted">
                {status} {statusText}, {formatBytes(size ?? 0)}
              </p>
            )}
          </div>
          <TestResults {...report} />
          {linesByScript({ ...report, errors: [] }).map(([source, lines]) => (
            <div key={source} className="px-3 select-text">
              <p className="text-xs text-muted">{source}</p>
              <LogLines lines={lines} />
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

const outcomes = {
  passed: { Icon: Check, label: 'Passed', color: 'text-success' },
  failed: { Icon: AlertCircle, label: 'Failed', color: 'text-danger' },
  skipped: { Icon: Minus, label: 'Skipped', color: 'text-muted' },
};

function Outcome({ kind }: { kind: keyof typeof outcomes }) {
  const { Icon, label, color } = outcomes[kind];
  return (
    <span className={`flex w-17 shrink-0 items-center gap-1 font-medium ${color}`}>
      <Icon size={13} aria-hidden /> {label}
    </span>
  );
}
